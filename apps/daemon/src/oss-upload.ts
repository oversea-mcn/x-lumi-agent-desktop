import { createHmac, randomUUID } from "node:crypto";
import { closeSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { basename, extname } from "node:path";
import { probeMediaFile } from "@lumi-desktop/tools-media";
import type { LumiCloudAccountStore } from "./lumi-cloud.ts";

const OSS_PART_SIZE = 10 * 1024 * 1024;
const PART_MAX_RETRIES = 3;

interface ScopedStsResult {
  accessKeyId: string;
  accessKeySecret: string;
  securityToken: string;
  expiration: string;
  bucket: string;
  region: string;
  uploadEndpoint: string;
  publicBase: string;
  keyPrefix: string;
}

export interface UploadedCloudAsset {
  id: string;
  url: string;
  name: string;
  kind: "image" | "video" | "document";
  bytes: number;
  width: number | null;
  height: number | null;
  durationSec: number | null;
}

const MIME_BY_EXT: Record<string, string> = {
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".m4v": "video/x-m4v",
  ".webm": "video/webm",
  ".mkv": "video/x-matroska",
  ".avi": "video/x-msvideo",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".heic": "image/heic",
  ".pdf": "application/pdf",
};

function mimeFromFilePath(filePath: string): string {
  return MIME_BY_EXT[extname(filePath).toLowerCase()] ?? "application/octet-stream";
}

function encodeOssPath(key: string): string {
  return key
    .replace(/^\/+/, "")
    .split("/")
    .map((s) => encodeURIComponent(s))
    .join("/");
}

function signOssV1(opts: {
  accessKeyId: string;
  accessKeySecret: string;
  securityToken: string;
  method: string;
  contentType: string;
  ossDate: string;
  canonicalResource: string;
}): string {
  const stringToSign = [
    opts.method.toUpperCase(),
    "",
    opts.contentType,
    opts.ossDate,
    `x-oss-date:${opts.ossDate}`,
    `x-oss-security-token:${opts.securityToken}`,
    opts.canonicalResource,
  ].join("\n");

  const sig = createHmac("sha1", opts.accessKeySecret)
    .update(stringToSign, "utf8")
    .digest("base64");
  return `OSS ${opts.accessKeyId}:${sig}`;
}

function resolveFallbackEndpoint(sts: ScopedStsResult): string | null {
  const current = sts.uploadEndpoint.trim().toLowerCase();
  const region = sts.region.trim().toLowerCase();
  if (!region || !current.includes("oss-accelerate")) return null;
  const regional = `oss-${region}.aliyuncs.com`;
  return regional === current ? null : regional;
}

async function callCloudJson<T>(
  lumiCloud: LumiCloudAccountStore,
  method: "GET" | "POST",
  apiPath: string,
  body?: Record<string, unknown>,
): Promise<{ ok: boolean; status: number; data: T | { error?: string } }> {
  const encoded = body ? new TextEncoder().encode(JSON.stringify(body)) : null;
  const res = await lumiCloud.proxyRequest({
    method,
    apiPath,
    body: encoded ? encoded.buffer : null,
    contentType: body ? "application/json" : null,
  });
  const text = new TextDecoder("utf-8").decode(res.body);
  let data: unknown = {};
  try {
    data = JSON.parse(text);
  } catch {
    data = { error: text };
  }
  return {
    ok: res.status >= 200 && res.status < 300,
    status: res.status,
    data: data as T | { error?: string },
  };
}

function readChunk(filePath: string, offset: number, length: number): Buffer {
  const fd = openSync(filePath, "r");
  try {
    const buf = Buffer.allocUnsafe(length);
    let totalRead = 0;
    while (totalRead < length) {
      const n = readSync(fd, buf, totalRead, length - totalRead, offset + totalRead);
      if (n <= 0) break;
      totalRead += n;
    }
    return totalRead === length ? buf : buf.subarray(0, totalRead);
  } finally {
    closeSync(fd);
  }
}

async function ossFetchWithFallback(
  sts: ScopedStsResult,
  endpointRef: { endpoint: string },
  buildUrl: (endpoint: string) => string,
  init: {
    method: string;
    headers: Record<string, string>;
    body?: Uint8Array<ArrayBuffer> | string;
  },
): Promise<Response> {
  try {
    return await fetch(buildUrl(endpointRef.endpoint), {
      ...init,
      signal: AbortSignal.timeout(120_000),
    });
  } catch (err) {
    const fallback = resolveFallbackEndpoint(sts);
    if (fallback && endpointRef.endpoint !== fallback) {
      endpointRef.endpoint = fallback;
      return fetch(buildUrl(endpointRef.endpoint), {
        ...init,
        signal: AbortSignal.timeout(120_000),
      });
    }
    throw err;
  }
}

function splitNameExt(name: string): { base: string; ext: string } {
  const ext = extname(name);
  if (!ext) return { base: name, ext: "" };
  return { base: name.slice(0, -ext.length), ext };
}

/**
 * 在用户点击「通过审核」后，按需把工作区本地视频/图片直传至云端租户隔离 OSS 并登记为工作区资产。
 * 签字前绝不调用本函数，彻底遵守本地优先与零浪费流量原则。
 */
export async function uploadLocalFileToCloudAsset(input: {
  lumiCloud: LumiCloudAccountStore;
  workspaceId: string;
  localPath: string;
  allowedRoots: string[];
  kind: "image" | "video" | "document";
  tags?: string[];
}): Promise<UploadedCloudAsset> {
  const { lumiCloud, workspaceId, localPath, allowedRoots, kind, tags } = input;
  const st = statSync(localPath);
  const bytes = st.size;
  const mimeType = mimeFromFilePath(localPath);
  const originalName = basename(localPath);
  const ext = extname(localPath).toLowerCase();

  // 1. 探测视频/图片尺寸与时长（供云端发布预检）
  let width: number | null = null;
  let height: number | null = null;
  let durationSec: number | null = null;
  if (kind === "video" || kind === "image") {
    try {
      const probed = await probeMediaFile(localPath, allowedRoots);
      if (probed.width && probed.width > 0) width = Math.round(probed.width);
      if (probed.height && probed.height > 0) height = Math.round(probed.height);
      if (probed.durationSec && probed.durationSec > 0) durationSec = probed.durationSec;
    } catch {
      // ffprobe 不可用时继续上传
    }
  }

  // 2. 申请租户 + 工作区锁前缀短效 STS
  const stsRes = await callCloudJson<ScopedStsResult>(
    lumiCloud,
    "POST",
    `workspaces/${encodeURIComponent(workspaceId)}/uploads/sts`,
    {},
  );
  if (!stsRes.ok || !("accessKeyId" in stsRes.data)) {
    const msg = (stsRes.data as { error?: string })?.error || `获取上传凭证失败 (${stsRes.status})`;
    throw new Error(msg);
  }
  const sts = stsRes.data;
  const prefix = sts.keyPrefix.replace(/\/+$/, "");
  const ossKey = `${prefix}/${randomUUID()}${ext}`;
  const encodedKey = encodeOssPath(ossKey);
  const endpointRef = { endpoint: sts.uploadEndpoint };

  // 3. ≤10MB 单 PUT 直传；>10MB 标准 OSS Multipart 分片直传
  if (bytes <= OSS_PART_SIZE) {
    const fileBuf = readFileSync(localPath);
    const ossDate = new Date().toUTCString();
    const auth = signOssV1({
      accessKeyId: sts.accessKeyId,
      accessKeySecret: sts.accessKeySecret,
      securityToken: sts.securityToken,
      method: "PUT",
      contentType: mimeType,
      ossDate,
      canonicalResource: `/${sts.bucket}/${ossKey}`,
    });
    const putRes = await ossFetchWithFallback(
      sts,
      endpointRef,
      (ep) => `https://${sts.bucket}.${ep}/${encodedKey}`,
      {
        method: "PUT",
        headers: {
          "content-type": mimeType,
          "x-oss-date": ossDate,
          "x-oss-security-token": sts.securityToken,
          authorization: auth,
        },
        body: new Uint8Array(fileBuf),
      },
    );
    if (!putRes.ok) {
      const errText = await putRes.text().catch(() => "");
      throw new Error(`上传素材失败 (${putRes.status}): ${errText.slice(0, 200)}`);
    }
  } else {
    // InitiateMultipartUpload
    const initDate = new Date().toUTCString();
    const initAuth = signOssV1({
      accessKeyId: sts.accessKeyId,
      accessKeySecret: sts.accessKeySecret,
      securityToken: sts.securityToken,
      method: "POST",
      contentType: mimeType,
      ossDate: initDate,
      canonicalResource: `/${sts.bucket}/${ossKey}?uploads`,
    });
    const initRes = await ossFetchWithFallback(
      sts,
      endpointRef,
      (ep) => `https://${sts.bucket}.${ep}/${encodedKey}?uploads`,
      {
        method: "POST",
        headers: {
          "content-type": mimeType,
          "x-oss-date": initDate,
          "x-oss-security-token": sts.securityToken,
          authorization: initAuth,
        },
      },
    );
    const initXml = await initRes.text();
    if (!initRes.ok) {
      throw new Error(`初始化分片上传失败 (${initRes.status}): ${initXml.slice(0, 200)}`);
    }
    const uploadIdMatch = /<UploadId>([^<]+)<\/UploadId>/.exec(initXml);
    const uploadId = uploadIdMatch?.[1]?.trim();
    if (!uploadId) {
      throw new Error("初始化分片上传未返回 UploadId");
    }

    const totalParts = Math.ceil(bytes / OSS_PART_SIZE);
    const etags: Array<{ partNumber: number; etag: string }> = [];

    for (let partNumber = 1; partNumber <= totalParts; partNumber++) {
      const offset = (partNumber - 1) * OSS_PART_SIZE;
      const chunkLen = Math.min(OSS_PART_SIZE, bytes - offset);
      const chunk = readChunk(localPath, offset, chunkLen);

      let uploadedEtag: string | null = null;
      let lastErr: unknown = null;
      for (let attempt = 1; attempt <= PART_MAX_RETRIES; attempt++) {
        try {
          const partDate = new Date().toUTCString();
          const partAuth = signOssV1({
            accessKeyId: sts.accessKeyId,
            accessKeySecret: sts.accessKeySecret,
            securityToken: sts.securityToken,
            method: "PUT",
            contentType: "",
            ossDate: partDate,
            canonicalResource: `/${sts.bucket}/${ossKey}?partNumber=${partNumber}&uploadId=${uploadId}`,
          });
          const partRes = await ossFetchWithFallback(
            sts,
            endpointRef,
            (ep) =>
              `https://${sts.bucket}.${ep}/${encodedKey}?partNumber=${partNumber}&uploadId=${encodeURIComponent(uploadId)}`,
            {
              method: "PUT",
              headers: {
                "x-oss-date": partDate,
                "x-oss-security-token": sts.securityToken,
                authorization: partAuth,
              },
              body: new Uint8Array(chunk),
            },
          );
          if (!partRes.ok) {
            const errTxt = await partRes.text().catch(() => "");
            throw new Error(
              `分片 ${partNumber}/${totalParts} 上传失败 (${partRes.status}): ${errTxt.slice(0, 160)}`,
            );
          }
          const etag = partRes.headers.get("etag") ?? partRes.headers.get("ETag");
          if (!etag) throw new Error(`分片 ${partNumber} 未返回 ETag`);
          uploadedEtag = etag;
          break;
        } catch (err) {
          lastErr = err;
        }
      }
      if (!uploadedEtag) {
        throw lastErr instanceof Error ? lastErr : new Error(`分片 ${partNumber} 上传失败`);
      }
      etags.push({ partNumber, etag: uploadedEtag });
    }

    // CompleteMultipartUpload
    const completeXml = [
      "<CompleteMultipartUpload>",
      ...etags.map(
        (p) => `<Part><PartNumber>${p.partNumber}</PartNumber><ETag>${p.etag}</ETag></Part>`,
      ),
      "</CompleteMultipartUpload>",
    ].join("");
    const compDate = new Date().toUTCString();
    const compAuth = signOssV1({
      accessKeyId: sts.accessKeyId,
      accessKeySecret: sts.accessKeySecret,
      securityToken: sts.securityToken,
      method: "POST",
      contentType: "application/xml",
      ossDate: compDate,
      canonicalResource: `/${sts.bucket}/${ossKey}?uploadId=${uploadId}`,
    });
    const compRes = await ossFetchWithFallback(
      sts,
      endpointRef,
      (ep) => `https://${sts.bucket}.${ep}/${encodedKey}?uploadId=${encodeURIComponent(uploadId)}`,
      {
        method: "POST",
        headers: {
          "content-type": "application/xml",
          "x-oss-date": compDate,
          "x-oss-security-token": sts.securityToken,
          authorization: compAuth,
        },
        body: completeXml,
      },
    );
    if (!compRes.ok) {
      const errTxt = await compRes.text().catch(() => "");
      throw new Error(`合并上传分片失败 (${compRes.status}): ${errTxt.slice(0, 200)}`);
    }
  }

  // 4. 登记云端素材（遇 409 重名自动追加序号重试）
  const publicUrl = `${sts.publicBase.replace(/\/+$/, "")}/${encodedKey}`;
  const { base, ext: nameExt } = splitNameExt(originalName);
  let candidateName = originalName;
  for (let attempt = 0; attempt < 15; attempt++) {
    if (attempt > 0) {
      candidateName = `${base} (${attempt})${nameExt}`.slice(0, 190);
    }
    const regRes = await callCloudJson<{
      id: string;
      url: string;
      name: string;
      bytes: number;
      width: number | null;
      height: number | null;
      durationSec: number | null;
    }>(lumiCloud, "POST", `workspaces/${encodeURIComponent(workspaceId)}/assets`, {
      name: candidateName,
      kind,
      url: publicUrl,
      mimeType,
      bytes,
      width,
      height,
      durationSec,
      tags: tags ?? ["桌面端发布"],
    });
    if (regRes.ok && "id" in regRes.data) {
      return {
        id: regRes.data.id,
        url: regRes.data.url || publicUrl,
        name: regRes.data.name || candidateName,
        kind,
        bytes: regRes.data.bytes ?? bytes,
        width: regRes.data.width ?? width,
        height: regRes.data.height ?? height,
        durationSec: regRes.data.durationSec ?? durationSec,
      };
    }
    if (regRes.status !== 409) {
      const errMsg =
        (regRes.data as { error?: string })?.error || `登记素材失败 (${regRes.status})`;
      throw new Error(errMsg);
    }
  }

  throw new Error("云端素材库存在过多同名文件，登记失败");
}
