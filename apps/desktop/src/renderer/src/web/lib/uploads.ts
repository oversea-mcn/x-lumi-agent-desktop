/**
 * 前端 OSS 直传模块(参考 lumi-mvp features/uploads.ts + chat-uploads.ts,零第三方重型 SDK):
 * - 调控制面 POST /api/workspaces/:id/uploads/sts 拿租户+工作区锁前缀的 15 分钟 STS;
 * - 长传自动续签 STS(距过期不足 3 分钟或遇 403 自动刷新,防止大视频超过 15 分钟失败);
 * - ≤10MB 走单次 PUT 直传加速端点(x-oss-date + x-oss-security-token + WebCrypto HMAC-SHA1);
 * - >10MB 走标准 OSS Multipart 分片直传(10MB 分片、3 路并发、单分片 3 次重试、支持断点续传 Checkpoint);
 * - 加速端点网络中断时自动降级到同地域公网端点重试(零控制面中转压力);
 * - 主动取消才 Abort 清理分片;网络波动保留 Checkpoint 供重试续传;
 * - 上传前并行量图片宽高 / 视频宽高与时长、按 name-available 查重、409 自动换名重试;
 * - 传完调 POST /api/workspaces/:id/assets 登记(落库 CDN URL,不把加速域名存库)。
 */
import {
  ApiError,
  type AssetInfo,
  type AssetKind,
  assetsApi,
  type Caller,
  type ScopedStsResult,
} from "./api";

export const OSS_PART_SIZE = 10 * 1024 * 1024;
export const OSS_PARALLEL = 3;
export const MAX_UPLOAD_BYTES = 2 * 1024 * 1024 * 1024;
const PART_MAX_RETRIES = 3;
const MAX_RENAMES = 20;
const MAX_BASE_NAME_LEN = 120;
const STS_REFRESH_BUFFER_MS = 3 * 60 * 1000;

const EXT_MIME: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
  heic: "image/heic",
  mp4: "video/mp4",
  mov: "video/quicktime",
  m4v: "video/x-m4v",
  webm: "video/webm",
  avi: "video/x-msvideo",
  mkv: "video/x-matroska",
  flv: "video/x-flv",
  wmv: "video/x-ms-wmv",
  pdf: "application/pdf",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  md: "text/markdown",
  markdown: "text/markdown",
  txt: "text/plain",
  zip: "application/zip",
  tar: "application/x-tar",
  gz: "application/gzip",
  tgz: "application/gzip",
  bz2: "application/x-bzip2",
  xz: "application/x-xz",
  "7z": "application/x-7z-compressed",
};

/** 文件选择框统一的 accept:图片 / 视频 / 常见文档(用于素材库与社媒发布)。 */
export const UPLOAD_ACCEPT =
  "image/*,video/*,.mp4,.mov,.m4v,.webm,.avi,.mkv,.flv,.wmv,.pdf,.doc,.docx,.txt,.md,.markdown,application/pdf,text/plain,text/markdown";

/** 对话输入框专用 accept:在图片 / 视频 / 文档之外额外放行常见压缩包(用于技能套件等文件安装)。 */
export const CHAT_UPLOAD_ACCEPT = `${UPLOAD_ACCEPT},.zip,.tar,.gz,.tgz,.bz2,.xz,.tar.gz,.tar.xz,.tar.bz2,.7z,application/zip,application/x-zip-compressed,application/gzip,application/x-gzip,application/x-tar,application/x-7z-compressed,application/x-bzip2,application/x-xz`;

const ARCHIVE_MIMES = new Set([
  "application/zip",
  "application/x-zip-compressed",
  "application/gzip",
  "application/x-gzip",
  "application/x-tar",
  "application/x-7z-compressed",
  "application/x-bzip2",
  "application/x-xz",
]);

const ARCHIVE_EXT_RE = /\.(?:zip|tar(?:\.(?:gz|bz2|xz))?|tgz|gz|bz2|xz|7z)$/i;
const COMPOUND_ARCHIVE_EXT_RE = /\.(tar\.(?:gz|bz2|xz))$/i;

function splitFilenameExt(name: string): { base: string; ext: string } {
  const compound = COMPOUND_ARCHIVE_EXT_RE.exec(name);
  if (compound?.[1]) {
    return {
      base: name.slice(0, compound.index),
      ext: `.${compound[1].toLowerCase()}`,
    };
  }
  const single = /\.([A-Za-z0-9]{1,10})$/.exec(name);
  if (single?.[1]) {
    return {
      base: name.slice(0, single.index),
      ext: `.${single[1].toLowerCase()}`,
    };
  }
  return { base: name, ext: "" };
}

export class UploadAbortedError extends Error {
  constructor() {
    super("上传已取消");
    this.name = "UploadAbortedError";
  }
}

class NonRetryableUploadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NonRetryableUploadError";
  }
}

class NetworkUploadError extends Error {
  constructor(message = "网络中断，请重试") {
    super(message);
    this.name = "NetworkUploadError";
  }
}

class NoSuchUploadError extends Error {
  constructor() {
    super("分片上传会话已过期");
    this.name = "NoSuchUploadError";
  }
}

export function isUploadAborted(err: unknown): boolean {
  return err instanceof UploadAbortedError;
}

export function mimeFromName(name: string): string {
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || dot === name.length - 1) return "";
  const ext = name.slice(dot + 1).toLowerCase();
  return EXT_MIME[ext] ?? "";
}

export function classifyFileKind(
  file: Pick<File, "name" | "type">,
  opts?: { allowArchives?: boolean },
): AssetKind | null {
  const mime = (file.type || mimeFromName(file.name)).toLowerCase();
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("video/")) return "video";
  if (
    mime === "application/pdf" ||
    mime === "text/plain" ||
    mime === "text/markdown" ||
    mime === "application/msword" ||
    mime === "application/vnd.openxmlformats-officedocument.wordprocessingml.document" ||
    /\.(pdf|docx?|txt|md|markdown)$/i.test(file.name)
  ) {
    return "document";
  }
  if (opts?.allowArchives && (ARCHIVE_MIMES.has(mime) || ARCHIVE_EXT_RE.test(file.name))) {
    return "file";
  }
  return null;
}

export function dragHasFiles(dt: DataTransfer | null | undefined): boolean {
  return Boolean(dt && Array.from(dt.types ?? []).includes("Files"));
}

/** 从剪贴板事件提取文件(优先读 files,为空时回退读 items)。 */
export function extractClipboardFiles(data: DataTransfer | null | undefined): File[] {
  if (!data) return [];
  const direct = Array.from(data.files ?? []);
  if (direct.length > 0) return direct;
  const fromItems: File[] = [];
  for (const item of Array.from(data.items ?? [])) {
    if (item.kind === "file") {
      const f = item.getAsFile();
      if (f) fromItems.push(f);
    }
  }
  return fromItems;
}

function stamp(d = new Date()): string {
  const p2 = (n: number) => String(n).padStart(2, "0");
  return `${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}`;
}

function sanitizeBase(raw: string): string {
  return raw
    .replace(/[\r\n\t]+/g, " ")
    .trim()
    .slice(0, MAX_BASE_NAME_LEN)
    .trim();
}

export function initialAssetName(file: Pick<File, "name" | "type">, kind: AssetKind): string {
  const raw = (file.name || "").replace(/[\r\n\t]+/g, " ").trim();
  const { base: rawBase, ext } = splitFilenameExt(raw);
  const base = sanitizeBase(rawBase);
  if (kind === "image") {
    const label = base && !/^image$/i.test(base) ? base : "贴图";
    return `${label}-${stamp()}${ext}`;
  }
  if (kind === "document") {
    const docExt = ext || (file.type === "application/pdf" ? ".pdf" : ".txt");
    return `${base || "文档"}-${stamp()}${docExt}`;
  }
  if (kind === "file") {
    return base ? `${base}${ext}` : `压缩包-${stamp()}${ext || ".zip"}`;
  }
  return base ? `${base}${ext}` : `视频-${stamp()}${ext || ".mp4"}`;
}

export function appendDuplicateSuffix(name: string, n: number): string {
  const { base, ext } = splitFilenameExt(name);
  return ext && base ? `${base}-${n}${ext}` : `${name}-${n}`;
}

export function buildBrowserObjectKey(
  keyPrefix: string,
  filename: string,
  now = new Date(),
): string {
  const prefix = keyPrefix.replace(/^\/+/, "").replace(/\/?$/, "/");
  const ym = `${now.getUTCFullYear()}${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
  const id =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID().replaceAll("-", "")
      : `${Date.now().toString(16)}${Math.random().toString(16).slice(2, 18)}`;
  const { ext } = splitFilenameExt(filename.split(/[\\/]/).pop() ?? "");
  return `${prefix}${ym}/${id}${ext}`;
}

function encodeOssPath(key: string): string {
  return key
    .replace(/^\/+/, "")
    .split("/")
    .map((s) => encodeURIComponent(s))
    .join("/");
}

/** 浏览器端 OSS V1 签名(使用 x-oss-date + x-oss-security-token,避开浏览器禁止设置 Date 头的限制)。 */
export async function signBrowserOssV1(opts: {
  accessKeyId: string;
  accessKeySecret: string;
  securityToken: string;
  method: string;
  contentType: string;
  ossDate: string;
  canonicalResource: string;
}): Promise<string> {
  const stringToSign = [
    opts.method.toUpperCase(),
    "",
    opts.contentType,
    opts.ossDate,
    `x-oss-date:${opts.ossDate}`,
    `x-oss-security-token:${opts.securityToken}`,
    opts.canonicalResource,
  ].join("\n");

  const enc = new TextEncoder();
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    enc.encode(opts.accessKeySecret),
    { name: "HMAC", hash: "SHA-1" },
    false,
    ["sign"],
  );
  const sigBuf = await crypto.subtle.sign("HMAC", cryptoKey, enc.encode(stringToSign));
  const bytes = new Uint8Array(sigBuf);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return `OSS ${opts.accessKeyId}:${btoa(bin)}`;
}

async function readImageDims(file: File): Promise<{ width: number; height: number } | null> {
  if (typeof createImageBitmap !== "function") return null;
  try {
    const bmp = await createImageBitmap(file);
    const dims = { width: bmp.width, height: bmp.height };
    bmp.close();
    return dims.width > 0 && dims.height > 0 ? dims : null;
  } catch {
    return null;
  }
}

export interface VideoMeta {
  width: number | null;
  height: number | null;
  durationSec: number | null;
}

async function readVideoMeta(file: File): Promise<VideoMeta | null> {
  if (typeof document === "undefined" || typeof URL === "undefined") return null;
  const blobUrl = URL.createObjectURL(file);
  try {
    return await new Promise<VideoMeta | null>((resolve) => {
      const video = document.createElement("video");
      video.preload = "metadata";
      let done = false;
      const finish = (v: VideoMeta | null) => {
        if (done) return;
        done = true;
        video.onloadedmetadata = null;
        video.onerror = null;
        video.removeAttribute("src");
        video.load();
        resolve(v);
      };
      const timer = setTimeout(() => finish(null), 5000);
      video.onloadedmetadata = () => {
        clearTimeout(timer);
        const width =
          Number.isInteger(video.videoWidth) && video.videoWidth > 0 ? video.videoWidth : null;
        const height =
          Number.isInteger(video.videoHeight) && video.videoHeight > 0 ? video.videoHeight : null;
        const durationSec =
          Number.isFinite(video.duration) && video.duration > 0 ? video.duration : null;
        finish(width || height || durationSec ? { width, height, durationSec } : null);
      };
      video.onerror = () => {
        clearTimeout(timer);
        finish(null);
      };
      video.src = blobUrl;
    });
  } finally {
    URL.revokeObjectURL(blobUrl);
  }
}

function sleepWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(new UploadAbortedError());
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new UploadAbortedError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export interface XhrRequest {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: Blob | string | null;
  onProgress?: (loaded: number, total: number) => void;
  signal?: AbortSignal;
}

export interface XhrResult {
  status: number;
  responseText: string;
  etag: string | null;
}

export type XhrTransport = (opts: XhrRequest) => Promise<XhrResult>;

export function sendXhr(opts: XhrRequest): Promise<XhrResult> {
  if (opts.signal?.aborted) return Promise.reject(new UploadAbortedError());
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(opts.method, opts.url, true);
    for (const [k, v] of Object.entries(opts.headers)) {
      xhr.setRequestHeader(k, v);
    }
    const onAbort = () => xhr.abort();
    opts.signal?.addEventListener("abort", onAbort, { once: true });
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && opts.onProgress) opts.onProgress(e.loaded, e.total);
    };
    xhr.onload = () => {
      opts.signal?.removeEventListener("abort", onAbort);
      resolve({
        status: xhr.status,
        responseText: xhr.responseText,
        etag: xhr.getResponseHeader("ETag") ?? xhr.getResponseHeader("etag"),
      });
    };
    xhr.onerror = () => {
      opts.signal?.removeEventListener("abort", onAbort);
      reject(new NetworkUploadError("网络中断，请重试"));
    };
    xhr.onabort = () => {
      opts.signal?.removeEventListener("abort", onAbort);
      reject(new UploadAbortedError());
    };
    xhr.send(opts.body);
  });
}

/** 加速域名网络不可达时可降级的同地域公网端点(无须经过控制面中转)。 */
export function resolveFallbackUploadEndpoint(sts: ScopedStsResult): string | null {
  const current = sts.uploadEndpoint.trim().toLowerCase();
  const region = sts.region.trim().toLowerCase();
  if (!region || !current.includes("oss-accelerate")) return null;
  const regional = `oss-${region}.aliyuncs.com`;
  return regional === current ? null : regional;
}

export interface StsSession {
  current(): ScopedStsResult;
  getValid(forceRefresh?: boolean, failedToken?: string): Promise<ScopedStsResult>;
  getEndpoint(): string;
  switchToFallbackEndpoint(): boolean;
}

export function createStsSession(
  initial: ScopedStsResult,
  refresh: () => Promise<ScopedStsResult>,
  now: () => number = Date.now,
): StsSession {
  let latest = initial;
  let pendingRefresh: Promise<ScopedStsResult> | null = null;
  let useFallbackEndpoint = false;

  const isExpiringSoon = (sts: ScopedStsResult): boolean => {
    const exp = Date.parse(sts.expiration);
    if (!Number.isFinite(exp)) return false;
    return exp - now() <= STS_REFRESH_BUFFER_MS;
  };

  return {
    current: () => latest,
    async getValid(forceRefresh = false, failedToken?: string) {
      // 并发 403 场景:如果已有别的请求把 token 刷新过了,直接复用最新凭证不再重复刷
      if (forceRefresh && failedToken && latest.securityToken !== failedToken) {
        return latest;
      }
      if (!forceRefresh && !isExpiringSoon(latest)) return latest;
      if (!pendingRefresh) {
        pendingRefresh = refresh()
          .then((fresh) => {
            latest = fresh;
            return fresh;
          })
          .finally(() => {
            pendingRefresh = null;
          });
      }
      return pendingRefresh;
    },
    getEndpoint() {
      if (useFallbackEndpoint) {
        return resolveFallbackUploadEndpoint(latest) ?? latest.uploadEndpoint;
      }
      return latest.uploadEndpoint;
    },
    switchToFallbackEndpoint() {
      if (useFallbackEndpoint) return false;
      if (!resolveFallbackUploadEndpoint(latest)) return false;
      useFallbackEndpoint = true;
      return true;
    },
  };
}

interface MultipartCheckpoint {
  ossKey: string;
  uploadId: string;
  uploadedParts: Map<number, string>;
}

const MULTIPART_CHECKPOINTS = new Map<string, MultipartCheckpoint>();

export function clearMultipartCheckpoints(): void {
  MULTIPART_CHECKPOINTS.clear();
}

const SAMPLE_HASH_BYTES = 4096;

/** 只抽样读取文件首尾各 4KB 做 SHA-256,用于区分同名同大小同 mtime 但内容不同的文件。 */
export async function sampleFileContentHash(file: File): Promise<string> {
  if (typeof crypto === "undefined" || !crypto.subtle || file.size <= 0) return "";
  try {
    const headEnd = Math.min(file.size, SAMPLE_HASH_BYTES);
    const tailStart = Math.max(headEnd, file.size - SAMPLE_HASH_BYTES);
    const headBuf = new Uint8Array(await file.slice(0, headEnd).arrayBuffer());
    const tailBuf =
      tailStart < file.size
        ? new Uint8Array(await file.slice(tailStart, file.size).arrayBuffer())
        : new Uint8Array(0);
    const combined = new Uint8Array(headBuf.length + tailBuf.length);
    combined.set(headBuf, 0);
    combined.set(tailBuf, headBuf.length);
    const digest = await crypto.subtle.digest("SHA-256", combined);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  } catch {
    return "";
  }
}

export function buildUploadFingerprint(
  workspaceId: string,
  baseName: string,
  file: Pick<File, "name" | "size" | "lastModified"> & { webkitRelativePath?: string },
  contentSampleHash = "",
): string {
  return [
    workspaceId,
    baseName,
    file.webkitRelativePath ?? "",
    file.name,
    file.size,
    file.lastModified,
    contentSampleHash,
  ].join("\u0001");
}

async function signedOssRequest(
  sts: ScopedStsResult,
  opts: {
    method: string;
    key: string;
    query?: string;
    contentType?: string;
    body: Blob | string | null;
    endpoint?: string;
    transport?: XhrTransport;
    onProgress?: (loaded: number, total: number) => void;
    signal?: AbortSignal;
  },
): Promise<XhrResult> {
  if (opts.signal?.aborted) throw new UploadAbortedError();
  const cleanKey = opts.key.replace(/^\/+/, "");
  const query = opts.query ?? "";
  const contentType = opts.contentType ?? "";
  const ossDate = new Date().toUTCString();
  const canonicalResource = `/${sts.bucket}/${cleanKey}${query ? `?${query}` : ""}`;
  const authorization = await signBrowserOssV1({
    accessKeyId: sts.accessKeyId,
    accessKeySecret: sts.accessKeySecret,
    securityToken: sts.securityToken,
    method: opts.method,
    contentType,
    ossDate,
    canonicalResource,
  });
  const headers: Record<string, string> = {
    authorization,
    "x-oss-date": ossDate,
    "x-oss-security-token": sts.securityToken,
  };
  if (contentType) headers["content-type"] = contentType;
  const endpoint = opts.endpoint || sts.uploadEndpoint;
  const url = `https://${sts.bucket}.${endpoint}/${encodeOssPath(cleanKey)}${query ? `?${query}` : ""}`;
  return (opts.transport ?? sendXhr)({
    method: opts.method,
    url,
    headers,
    body: opts.body,
    onProgress: opts.onProgress,
    signal: opts.signal,
  });
}

async function signedOssWithAutoRefresh(
  session: StsSession,
  opts: {
    method: string;
    key: string;
    query?: string;
    contentType?: string;
    body: Blob | string | null;
    transport?: XhrTransport;
    onProgress?: (loaded: number, total: number) => void;
    onStage?: (stage: string) => void;
    signal?: AbortSignal;
  },
): Promise<XhrResult> {
  let sts = await session.getValid(false);
  let res: XhrResult;
  try {
    res = await signedOssRequest(sts, { ...opts, endpoint: session.getEndpoint() });
  } catch (err) {
    if (err instanceof NetworkUploadError && session.switchToFallbackEndpoint()) {
      opts.onStage?.("加速线路波动，改走地域直传");
      sts = await session.getValid(false);
      res = await signedOssRequest(sts, { ...opts, endpoint: session.getEndpoint() });
    } else {
      throw err;
    }
  }
  if (res.status === 403 && !opts.signal?.aborted) {
    sts = await session.getValid(true, sts.securityToken);
    res = await signedOssRequest(sts, { ...opts, endpoint: session.getEndpoint() });
  }
  return res;
}

async function putSmallObject(
  session: StsSession,
  key: string,
  file: File,
  mimeType: string,
  opts: {
    transport?: XhrTransport;
    onProgress?: (pct: number) => void;
    onStage?: (stage: string) => void;
    signal?: AbortSignal;
  } = {},
): Promise<void> {
  for (let attempt = 1; attempt <= PART_MAX_RETRIES; attempt++) {
    try {
      const res = await signedOssWithAutoRefresh(session, {
        method: "PUT",
        key,
        contentType: mimeType,
        body: file,
        transport: opts.transport,
        onStage: opts.onStage,
        onProgress: (loaded, total) => {
          const pct = total > 0 ? Math.min(99, Math.round((loaded / total) * 100)) : 0;
          opts.onProgress?.(pct);
        },
        signal: opts.signal,
      });
      if (res.status >= 200 && res.status < 300) {
        opts.onProgress?.(100);
        return;
      }
      if (res.status < 500) {
        throw new NonRetryableUploadError("上传没成功，请重试");
      }
      if (attempt >= PART_MAX_RETRIES) {
        throw new Error("上传没成功，请重试");
      }
    } catch (err) {
      if (isUploadAborted(err) || opts.signal?.aborted) throw new UploadAbortedError();
      if (err instanceof NonRetryableUploadError || attempt >= PART_MAX_RETRIES) throw err;
    }
    await sleepWithSignal(500 * attempt, opts.signal);
  }
}

function abortMultipartBestEffort(
  session: StsSession,
  key: string,
  uploadId: string,
  transport?: XhrTransport,
): void {
  // 清理请求独立发送,不复用已 aborted 的 signal,避免残留孤儿分片
  void signedOssRequest(session.current(), {
    method: "DELETE",
    key,
    query: `uploadId=${encodeURIComponent(uploadId)}`,
    body: null,
    endpoint: session.getEndpoint(),
    transport,
  }).catch(() => {});
}

async function uploadMultipartObject(
  session: StsSession,
  initialKey: string,
  file: File,
  mimeType: string,
  opts: {
    fingerprint: string;
    partSize?: number;
    transport?: XhrTransport;
    onProgress?: (pct: number) => void;
    onStage?: (stage: string) => void;
    signal?: AbortSignal;
  },
): Promise<{ ossKey: string }> {
  const partSize = opts.partSize ?? OSS_PART_SIZE;
  const runWithCheckpoint = async (allowReuse: boolean): Promise<{ ossKey: string }> => {
    const saved = allowReuse ? MULTIPART_CHECKPOINTS.get(opts.fingerprint) : undefined;
    const key = saved?.ossKey ?? initialKey;
    let uploadId = saved?.uploadId ?? "";
    let uploadedParts = saved?.uploadedParts ?? new Map<number, string>();

    if (!uploadId) {
      // 1. InitiateMultipartUpload
      const initRes = await signedOssWithAutoRefresh(session, {
        method: "POST",
        key,
        query: "uploads",
        contentType: mimeType,
        body: null,
        transport: opts.transport,
        onStage: opts.onStage,
        signal: opts.signal,
      });
      if (initRes.status < 200 || initRes.status >= 300) {
        throw new Error("上传没能启动，请重试");
      }
      uploadId = /<UploadId>([^<]+)<\/UploadId>/.exec(initRes.responseText)?.[1] ?? "";
      if (!uploadId) throw new Error("上传没能启动，请重试");
      uploadedParts = new Map<number, string>();
      MULTIPART_CHECKPOINTS.set(opts.fingerprint, { ossKey: key, uploadId, uploadedParts });
    } else if (uploadedParts.size > 0) {
      opts.onStage?.("断点续传中");
    }

    const batchAbort = new AbortController();
    const onParentAbort = () => batchAbort.abort();
    if (opts.signal?.aborted) {
      MULTIPART_CHECKPOINTS.delete(opts.fingerprint);
      abortMultipartBestEffort(session, key, uploadId, opts.transport);
      throw new UploadAbortedError();
    }
    opts.signal?.addEventListener("abort", onParentAbort, { once: true });

    let firstErr: unknown = null;
    try {
      // 2. 分片并发上传(已传分片直接跳过,支持断点续传)
      const partCount = Math.ceil(file.size / partSize);
      const loadedByPart = new Array<number>(partCount).fill(0);
      const etags = new Array<string>(partCount).fill("");
      const pendingIndices: number[] = [];

      for (let idx = 0; idx < partCount; idx++) {
        const partNumber = idx + 1;
        const start = idx * partSize;
        const end = Math.min(file.size, start + partSize);
        const existingEtag = uploadedParts.get(partNumber);
        if (existingEtag) {
          loadedByPart[idx] = end - start;
          etags[idx] = existingEtag;
        } else {
          pendingIndices.push(idx);
        }
      }

      const reportProgress = () => {
        const totalLoaded = loadedByPart.reduce((a, b) => a + b, 0);
        opts.onProgress?.(Math.min(99, Math.round((totalLoaded / file.size) * 100)));
      };
      if (uploadedParts.size > 0) reportProgress();

      let cursor = 0;
      const uploadOnePart = async (idx: number) => {
        const partNumber = idx + 1;
        const start = idx * partSize;
        const slice = file.slice(start, Math.min(file.size, start + partSize));
        for (let attempt = 1; attempt <= PART_MAX_RETRIES; attempt++) {
          try {
            const res = await signedOssWithAutoRefresh(session, {
              method: "PUT",
              key,
              query: `partNumber=${partNumber}&uploadId=${encodeURIComponent(uploadId)}`,
              contentType: "application/octet-stream",
              body: slice,
              transport: opts.transport,
              onStage: opts.onStage,
              onProgress: (loaded) => {
                loadedByPart[idx] = loaded;
                reportProgress();
              },
              signal: batchAbort.signal,
            });
            if (res.status >= 200 && res.status < 300) {
              if (!res.etag) throw new NonRetryableUploadError("上传校验失败，请重试");
              loadedByPart[idx] = slice.size;
              etags[idx] = res.etag;
              uploadedParts.set(partNumber, res.etag);
              reportProgress();
              return;
            }
            if (res.status === 404 && /NoSuchUpload/i.test(res.responseText)) {
              throw new NoSuchUploadError();
            }
            if (res.status < 500) {
              throw new NonRetryableUploadError("上传没成功，请重试");
            }
            if (attempt >= PART_MAX_RETRIES) {
              throw new Error("上传没成功，请重试");
            }
          } catch (err) {
            if (isUploadAborted(err) || batchAbort.signal.aborted) {
              throw new UploadAbortedError();
            }
            if (
              err instanceof NoSuchUploadError ||
              err instanceof NonRetryableUploadError ||
              attempt >= PART_MAX_RETRIES
            ) {
              throw err;
            }
          }
          await sleepWithSignal(500 * attempt, batchAbort.signal);
        }
      };

      const worker = async () => {
        while (cursor < pendingIndices.length && !batchAbort.signal.aborted) {
          const idx = pendingIndices[cursor++];
          if (idx === undefined) break;
          try {
            await uploadOnePart(idx);
          } catch (err) {
            // 只记录真实根因,不让 batchAbort 触发的同批 UploadAbortedError 覆盖真实失败
            if (!firstErr && (!isUploadAborted(err) || opts.signal?.aborted)) {
              firstErr = err;
            }
            batchAbort.abort();
            throw err;
          }
        }
      };
      if (pendingIndices.length > 0) {
        await Promise.all(
          Array.from({ length: Math.min(OSS_PARALLEL, pendingIndices.length) }, worker),
        );
      }

      // 3. CompleteMultipartUpload
      const xml = [
        "<CompleteMultipartUpload>",
        ...etags.map(
          (etag, idx) =>
            `<Part><PartNumber>${idx + 1}</PartNumber><ETag>${etag.replaceAll("&", "&amp;")}</ETag></Part>`,
        ),
        "</CompleteMultipartUpload>",
      ].join("");
      const completeRes = await signedOssWithAutoRefresh(session, {
        method: "POST",
        key,
        query: `uploadId=${encodeURIComponent(uploadId)}`,
        contentType: "application/xml",
        body: xml,
        transport: opts.transport,
        onStage: opts.onStage,
        signal: batchAbort.signal,
      });
      if (completeRes.status === 404 && /NoSuchUpload/i.test(completeRes.responseText)) {
        throw new NoSuchUploadError();
      }
      if (completeRes.status < 200 || completeRes.status >= 300) {
        throw new Error("文件保存没成功，请重试");
      }
      MULTIPART_CHECKPOINTS.delete(opts.fingerprint);
      opts.onProgress?.(100);
      return { ossKey: key };
    } catch (err) {
      batchAbort.abort();
      const rootErr = firstErr ?? err;
      const userAborted = Boolean(opts.signal?.aborted);
      // 仅用户主动取消或会话失效/不可恢复 4xx 时清理分片;网络波动保留 checkpoint 供续传
      if (
        userAborted ||
        rootErr instanceof NonRetryableUploadError ||
        rootErr instanceof NoSuchUploadError
      ) {
        MULTIPART_CHECKPOINTS.delete(opts.fingerprint);
        if (!(rootErr instanceof NoSuchUploadError)) {
          abortMultipartBestEffort(session, key, uploadId, opts.transport);
        }
      }
      throw userAborted ? new UploadAbortedError() : rootErr;
    } finally {
      opts.signal?.removeEventListener("abort", onParentAbort);
    }
  };

  try {
    return await runWithCheckpoint(true);
  } catch (err) {
    if (err instanceof NoSuchUploadError) {
      return runWithCheckpoint(false);
    }
    throw err;
  }
}

/** 选一个当前工作区不冲突的素材名(结合同批 taken 集合防并发撞名),超过上限直接报错避免白传大文件。 */
async function resolveAvailableName(
  caller: Caller,
  workspaceId: string,
  baseName: string,
  taken: Set<string>,
  claimed: Set<string>,
  signal?: AbortSignal,
): Promise<{ name: string; nextSuffix: number }> {
  let candidate = baseName;
  let nextSuffix = 2;
  const pickUnused = () => {
    while (taken.has(candidate.toLowerCase())) {
      candidate = appendDuplicateSuffix(baseName, nextSuffix++);
    }
    const lower = candidate.toLowerCase();
    taken.add(lower);
    claimed.add(lower);
  };
  pickUnused();
  for (let i = 0; i < MAX_RENAMES; i++) {
    if (signal?.aborted) throw new UploadAbortedError();
    try {
      await assetsApi.checkNameAvailable(caller, workspaceId, candidate);
      return { name: candidate, nextSuffix };
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        candidate = appendDuplicateSuffix(baseName, nextSuffix++);
        pickUnused();
        continue;
      }
      throw err;
    }
  }
  throw new Error("同名文件太多，请改个文件名再试");
}

export interface UploadWorkspaceFileOptions {
  caller: Caller;
  workspaceId: string;
  file: File;
  name?: string;
  tags?: string[];
  takenNames?: Set<string>;
  onProgress?: (pct: number) => void;
  onStage?: (stage: string) => void;
  signal?: AbortSignal;
  /** 是否允许上传压缩包(归类为 file,仅对话/首页输入框开启,媒体库与发布弹窗默认关闭)。 */
  allowArchives?: boolean;
  /** 仅单测注入用:自定义分片阈值与 XHR 传输。 */
  partSize?: number;
  transport?: XhrTransport;
}

/**
 * 从文件夹选择(webkitRelativePath)派生素材名与统一目标文件夹:
 * - 按文件夹上传时统一归入最顶层文件夹(folder = parts[0]),避免子目录裂成多个零散文件夹;
 * - 若有嵌套子目录,子目录名拼进素材名前缀以防重名。
 */
export function deriveBatchAssetMeta(file: Pick<File, "name"> & { webkitRelativePath?: string }): {
  name: string;
  folder: string | null;
  tags: string[];
} {
  const relativePath = file.webkitRelativePath || file.name || "";
  const parts = relativePath.split("/").filter(Boolean);
  const fileName = parts.pop() || file.name || "素材";
  const extMatch = /\.([A-Za-z0-9]{1,10})$/.exec(fileName);
  const ext = extMatch?.[1] ? `.${extMatch[1].toLowerCase()}` : "";
  const base = sanitizeBase(fileName.replace(/\.[^.]+$/, "")) || sanitizeBase(fileName) || "素材";
  const dirs = parts.map((p) => sanitizeBase(p)).filter(Boolean);
  const rootFolder = dirs[0] ?? null;
  const subDirs = dirs.slice(1);
  const prefix = subDirs.length ? `${subDirs.join("-")}-` : "";
  const combinedBase = sanitizeBase(`${prefix}${base}`) || "素材";
  return {
    name: `${combinedBase}${ext}`,
    folder: rootFolder,
    tags: rootFolder ? [rootFolder] : [],
  };
}

/**
 * 上传单个文件到当前工作区:
 * 1. 类型与大小校验 + 并行量图片宽高 / 视频宽高与时长;
 * 2. 查重选名 + 换发锁前缀 STS(长传自动续签);
 * 3. 直传 OSS 加速端点(≤10MB 单次 PUT / >10MB 3 并发分片 + 断点续传 + 加速线路失败降级地域端点);
 * 4. 登记到控制面 assets 表(遇 409 顺延编号重试,且写入共享 taken 集合)。
 */
export async function uploadWorkspaceFile(opts: UploadWorkspaceFileOptions): Promise<AssetInfo> {
  if (opts.signal?.aborted) throw new UploadAbortedError();
  const kind = classifyFileKind(opts.file, { allowArchives: opts.allowArchives });
  if (!kind) {
    throw new Error(
      opts.allowArchives
        ? "暂不支持这种文件类型，请传图片、视频、文档或压缩包"
        : "暂不支持这种文件类型，请传图片、视频或文档",
    );
  }
  if (opts.file.size > MAX_UPLOAD_BYTES) {
    throw new Error("文件超过 2GB 上限");
  }
  const mimeType = opts.file.type || mimeFromName(opts.file.name) || "application/octet-stream";
  const taken = opts.takenNames ?? new Set<string>();
  const claimed = new Set<string>();
  const releaseClaimed = () => {
    for (const lower of claimed) taken.delete(lower);
    claimed.clear();
  };
  const baseName = opts.name?.trim() ? sanitizeBase(opts.name) : initialAssetName(opts.file, kind);
  const partSize = opts.partSize ?? OSS_PART_SIZE;

  try {
    const [resolved, initialSts, imgDims, videoMeta] = await Promise.all([
      resolveAvailableName(opts.caller, opts.workspaceId, baseName, taken, claimed, opts.signal),
      assetsApi.issueSts(opts.caller, opts.workspaceId),
      kind === "image" ? readImageDims(opts.file) : Promise.resolve(null),
      kind === "video" ? readVideoMeta(opts.file) : Promise.resolve(null),
    ]);
    if (opts.signal?.aborted) throw new UploadAbortedError();

    const session = createStsSession(initialSts, () =>
      assetsApi.issueSts(opts.caller, opts.workspaceId),
    );
    const initialOssKey = buildBrowserObjectKey(
      initialSts.keyPrefix,
      opts.file.name || resolved.name,
    );
    let finalOssKey = initialOssKey;

    if (opts.file.size > partSize) {
      const sampleHash = await sampleFileContentHash(opts.file);
      const fingerprint = buildUploadFingerprint(opts.workspaceId, baseName, opts.file, sampleHash);
      const res = await uploadMultipartObject(session, initialOssKey, opts.file, mimeType, {
        fingerprint,
        partSize,
        transport: opts.transport,
        onProgress: opts.onProgress,
        onStage: opts.onStage,
        signal: opts.signal,
      });
      finalOssKey = res.ossKey;
    } else {
      await putSmallObject(session, initialOssKey, opts.file, mimeType, {
        transport: opts.transport,
        onProgress: opts.onProgress,
        onStage: opts.onStage,
        signal: opts.signal,
      });
    }
    if (opts.signal?.aborted) throw new UploadAbortedError();

    const publicBase = session.current().publicBase.replace(/\/+$/, "");
    const url = `${publicBase}/${encodeOssPath(finalOssKey)}`;

    // 登记到控制面 assets 表(极端并发下仍可能 409,顺延编号且共享 taken 集合)
    let registerName = resolved.name;
    let suffix = resolved.nextSuffix;
    const width = imgDims?.width ?? videoMeta?.width ?? null;
    const height = imgDims?.height ?? videoMeta?.height ?? null;
    const durationSec = videoMeta?.durationSec ?? null;

    for (let i = 0; i < MAX_RENAMES; i++) {
      if (opts.signal?.aborted) throw new UploadAbortedError();
      try {
        return await assetsApi.register(opts.caller, opts.workspaceId, {
          name: registerName,
          kind,
          url,
          mimeType,
          bytes: opts.file.size,
          width,
          height,
          durationSec,
          tags: opts.tags ?? [],
        });
      } catch (err) {
        if (err instanceof ApiError && err.status === 409) {
          do {
            registerName = appendDuplicateSuffix(baseName, suffix++);
          } while (taken.has(registerName.toLowerCase()));
          const lower = registerName.toLowerCase();
          taken.add(lower);
          claimed.add(lower);
          continue;
        }
        throw err;
      }
    }
    throw new Error("同名文件太多，请改个文件名再试");
  } catch (err) {
    // 上传失败或取消时释放本次预占的名称,避免续传重试被误改名为 -2
    releaseClaimed();
    throw err;
  }
}

export const ATTACHED_ASSETS_MARKER = "[本轮附带素材]";

export interface ParsedPromptAttachment {
  id: string;
  name: string;
  kind: AssetKind;
  /** 直连 CDN 地址(仅接受合法 https:// 链接,用于前端直出预览,避免经 ECS 302 跳转)。 */
  url?: string;
}

/** 构造发给 Agent 的提示词:若带附件则附上结构化素材引用,方便 Agent 直接看图/拉文件。 */
export function buildPromptWithAssets(text: string, assets: readonly AssetInfo[]): string {
  const clean = text.trim();
  if (assets.length === 0) return clean;
  const refs = assets
    .map((a) => {
      const safeName = a.name.replace(/[\r\n]+/g, " ").trim();
      return `- @${safeName} (类型: ${a.kind}, assetId: ${a.id}, url: ${a.url})`;
    })
    .join("\n");
  const lead = clean || "请查看并处理以下附带素材。";
  return `${lead}\n\n${ATTACHED_ASSETS_MARKER}\n${refs}`;
}

const ATTACHMENT_LINE_RE =
  /^- @(.+?) \(类型: (image|video|document|file), assetId: ([A-Za-z0-9_-]{1,128}), url: ([^\r\n]+)\)$/;

const TRUSTED_OSS_PUBLIC_HOST_RE = /^[a-z0-9][a-z0-9-]*\.oss-[a-z0-9-]+\.aliyuncs\.com$/;

function isTrustedAssetHost(host: string): boolean {
  if (host === "videos.lumipath.cn" || host.endsWith(".lumipath.cn")) return true;
  if (host === "solomcn.com" || host.endsWith(".solomcn.com")) return true;
  if (
    TRUSTED_OSS_PUBLIC_HOST_RE.test(host) &&
    !host.includes("-internal") &&
    !host.includes("vpc100") &&
    !host.includes("privatelink")
  ) {
    return true;
  }
  return false;
}

function parseSafeAssetCdnUrl(raw: string): string | undefined {
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== "https:") return undefined;
    if (u.username || u.password || u.port !== "") return undefined;
    const host = u.hostname.toLowerCase();
    if (!isTrustedAssetHost(host)) return undefined;
    return u.toString();
  } catch {
    return undefined;
  }
}

/** 从用户消息里拆出正文与附带素材清单,气泡展示时隐藏内部 ID 与链接。 */
export function parsePromptWithAssets(raw: string): {
  text: string;
  attachments: ParsedPromptAttachment[];
} {
  const sep = `\n\n${ATTACHED_ASSETS_MARKER}\n`;
  const idx = raw.lastIndexOf(sep);
  if (idx === -1) return { text: raw, attachments: [] };
  const text = raw.slice(0, idx);
  const tailLines = raw
    .slice(idx + sep.length)
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  if (tailLines.length === 0) return { text: raw, attachments: [] };

  const attachments: ParsedPromptAttachment[] = [];
  for (const line of tailLines) {
    const m = ATTACHMENT_LINE_RE.exec(line);
    if (!m?.[1] || !m[2] || !m[3] || !m[4]) return { text: raw, attachments: [] };
    const safeUrl = parseSafeAssetCdnUrl(m[4]);
    attachments.push({
      id: m[3],
      name: m[1],
      kind: m[2] as AssetKind,
      ...(safeUrl ? { url: safeUrl } : {}),
    });
  }
  return { text, attachments };
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}
