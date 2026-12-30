import { existsSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { type ApprovalRecord, getWorkspace, patchApprovalRecord } from "@lumi-desktop/db";
import {
  commentReplyPayloadSchema,
  type LocalPublishMediaItem,
  type LocalPublishTarget,
} from "@lumi-desktop/shared";
import { LumiPathClient } from "@lumi-desktop/tools-lumi";
import type { LumiCloudAccountStore } from "./lumi-cloud.ts";
import { uploadLocalFileToCloudAsset } from "./oss-upload.ts";
import type { InMemorySecretStore } from "./secrets.ts";

export interface ApprovalExecutionResult {
  ok: boolean;
  result?: unknown;
  errorMessage?: string;
}

export interface ApprovalExecutor {
  execute(card: ApprovalRecord): Promise<ApprovalExecutionResult>;
}

function isHttpUrl(raw: unknown): raw is string {
  if (typeof raw !== "string" || !raw.trim()) return false;
  try {
    const u = new URL(raw);
    return u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
}

interface CloudApprovalResponse {
  id: string;
  status: string;
  version: number;
  result?: {
    targets?: Array<{
      connectionId: string;
      platform: string;
      handle?: string;
      status: string;
      idempotencyKey: string;
      jobId?: string;
      scheduleJobId?: string;
      postId?: string;
      postUrl?: string;
      error?: string;
      errorCode?: string;
      updatedAt: string;
    }>;
    summary?: string;
  } | null;
  error?: string;
}

/**
 * 社媒发布与评论回复签核执行器：
 * 遵守「不伪造成功」与「签字前不上传 OSS」铁律 ——
 * 1. 优先复用已登录的 Lumi 云端会话（lumiCloud）：点击通过审核后按需直传本地素材到 OSS，
 *    再调用云端 POST /api/workspaces/:wsId/publish 一步执行真实发布；
 * 2. 若未登录 Lumi 账号但配置了旧版 LumiPath Token，则回落到旧版接口；
 * 3. 绝不自动重试，失败后保留已上传素材 URL 缓存，供人工确认后手动点击重试。
 */
export class LumiPathApprovalExecutor implements ApprovalExecutor {
  private readonly baseUrl: string;
  private readonly client: LumiPathClient;

  constructor(
    private readonly secrets: InMemorySecretStore,
    private readonly deps?: {
      sqlite?: DatabaseSync;
      lumiCloud?: LumiCloudAccountStore;
      baseUrl?: string;
    },
  ) {
    this.baseUrl = (
      deps?.baseUrl ??
      process.env.LUMIPATH_API_BASE_URL ??
      "https://app.lumipath.cn"
    ).replace(/\/$/, "");
    this.client = new LumiPathClient({
      baseUrl: this.baseUrl,
      getToken: () => this.secrets.getLumipathToken() ?? process.env.LUMIPATH_API_TOKEN,
    });
  }

  async execute(card: ApprovalRecord): Promise<ApprovalExecutionResult> {
    if (card.kind === "comment_reply") {
      return this.executeCommentReply(card);
    }
    if (card.kind === "social_publish") {
      return this.executeSocialPublish(card);
    }
    return {
      ok: false,
      errorMessage: `当前桌面端暂未接入 ${card.kind} 类型的外发执行器`,
    };
  }

  private async executeCommentReply(card: ApprovalRecord): Promise<ApprovalExecutionResult> {
    const raw = (card.frozenPayload ?? {}) as Record<string, unknown>;
    const normalizedInput = {
      platform: raw.platform,
      accountId: raw.accountId,
      commentId: raw.commentId,
      authorName: raw.authorName ?? raw.commentAuthor ?? "",
      originalComment: raw.originalComment ?? raw.commentExcerpt ?? "",
      replyText: raw.replyText,
    };
    const parsed = commentReplyPayloadSchema.safeParse(normalizedInput);
    if (!parsed.success) {
      return { ok: false, errorMessage: "评论回复签核载荷格式有误" };
    }

    const lumiCloud = this.deps?.lumiCloud;
    if (lumiCloud?.isSignedIn()) {
      const encoded = new TextEncoder().encode(
        JSON.stringify({
          replyText: parsed.data.replyText,
          text: parsed.data.replyText,
          connectionId: parsed.data.accountId,
        }),
      );
      const res = await lumiCloud.proxyRequest({
        method: "POST",
        apiPath: `workspaces/${encodeURIComponent(card.workspaceId)}/comments/${encodeURIComponent(parsed.data.commentId)}/reply`,
        body: encoded.buffer,
        contentType: "application/json",
      });
      const text = new TextDecoder("utf-8").decode(res.body);
      let data: unknown = text;
      try {
        data = JSON.parse(text);
      } catch {
        // 保留原文
      }
      if (res.status >= 200 && res.status < 300) {
        return { ok: true, result: data };
      }
      const errMsg =
        typeof data === "object" && data !== null && "error" in data
          ? String((data as { error?: unknown }).error ?? "")
          : text.slice(0, 240);
      return {
        ok: false,
        errorMessage: errMsg || `评论回复接口返回 ${res.status}`,
      };
    }

    const token = this.secrets.getLumipathToken() ?? process.env.LUMIPATH_API_TOKEN;
    if (!token) {
      return {
        ok: false,
        errorMessage: "请先登录 Lumi 账号后再签核回复评论。",
      };
    }
    try {
      const result = await this.client.replyComment({
        commentId: parsed.data.commentId,
        accountId: parsed.data.accountId,
        text: parsed.data.replyText,
        idempotencyKey: card.idempotencyKey,
      });
      return { ok: true, result };
    } catch (err) {
      return { ok: false, errorMessage: err instanceof Error ? err.message : String(err) };
    }
  }

  private async executeSocialPublish(card: ApprovalRecord): Promise<ApprovalExecutionResult> {
    const lumiCloud = this.deps?.lumiCloud;
    if (lumiCloud?.isSignedIn()) {
      return this.executeViaLumiCloud(card, lumiCloud);
    }

    // 未登录 Lumi 云端账号时，若配置了旧版独立 token 则回落直调
    const token = this.secrets.getLumipathToken() ?? process.env.LUMIPATH_API_TOKEN;
    if (!token) {
      return {
        ok: false,
        errorMessage:
          "请先登录 Lumi 账号（或配置 LumiPath 发布凭证）后再签核发布。内容已冻结，未发生任何外发。",
      };
    }
    try {
      const res = await fetch(`${this.baseUrl}/api/v1/social-posts`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          "idempotency-key": card.idempotencyKey,
        },
        body: JSON.stringify(card.frozenPayload),
      });
      const bodyText = await res.text();
      if (!res.ok) {
        return {
          ok: false,
          errorMessage: `发布接口返回 ${res.status}: ${bodyText.slice(0, 300)}`,
        };
      }
      let parsed: unknown = bodyText;
      try {
        parsed = JSON.parse(bodyText);
      } catch {
        // 保留原始文本
      }
      return { ok: true, result: parsed };
    } catch (err) {
      return {
        ok: false,
        errorMessage: err instanceof Error ? err.message : String(err),
      };
    }
  }

  private async executeViaLumiCloud(
    card: ApprovalRecord,
    lumiCloud: LumiCloudAccountStore,
  ): Promise<ApprovalExecutionResult> {
    const payload = structuredClone((card.frozenPayload ?? {}) as Record<string, unknown>);
    const ws = this.deps?.sqlite ? getWorkspace(this.deps.sqlite, card.workspaceId) : null;
    const allowedRoots = ws ? [ws.rootDir, ...ws.extraMountDirs] : [];

    // 1. 解析并校验目标账号（如果有 unbound:* 占位则尝试按最新绑定列表自动匹配）
    const rawTargets = Array.isArray(payload.targets)
      ? (payload.targets as LocalPublishTarget[])
      : [];
    const cloudConns = (await lumiCloud.fetchWorkspaceConnections(card.workspaceId)).filter(
      (c) => !c.disabled,
    );
    const resolvedTargets: LocalPublishTarget[] = [];
    for (const t of rawTargets) {
      if (t.connectionId && !t.connectionId.startsWith("unbound:")) {
        resolvedTargets.push(t);
        continue;
      }
      const matched = cloudConns.find((c) => c.platform.toLowerCase() === t.platform.toLowerCase());
      if (!matched) {
        return {
          ok: false,
          errorMessage: `尚未在当前品牌空间绑定 ${t.platform} 账号，请先到「账号」页授权绑定后再重试。`,
        };
      }
      resolvedTargets.push({
        ...t,
        connectionId: matched.connectionId,
        handle:
          t.handle ||
          (matched.username ? `@${matched.username.replace(/^@/, "")}` : matched.displayName),
      });
    }
    if (resolvedTargets.length === 0) {
      return { ok: false, errorMessage: "发布签核卡缺少目标社媒账号。" };
    }

    // 2. 按需上传本地素材到 OSS（已缓存 url 的跳过，失败重试绝不重复传大视频）
    const mediaList = Array.isArray(payload.media)
      ? (payload.media as LocalPublishMediaItem[])
      : [];
    let payloadDirty = false;
    const cloudMedia: Array<{
      assetId?: string;
      url: string;
      kind: "image" | "video" | "document";
      name?: string;
      bytes?: number | null;
      width?: number | null;
      height?: number | null;
      durationSec?: number | null;
    }> = [];

    try {
      for (const item of mediaList) {
        if (isHttpUrl(item.url)) {
          cloudMedia.push({
            ...(item.assetId ? { assetId: item.assetId } : {}),
            url: item.url,
            kind: item.kind,
            ...(item.name ? { name: item.name } : {}),
            bytes: item.bytes ?? null,
            width: item.width ?? null,
            height: item.height ?? null,
            durationSec: item.durationSec ?? null,
          });
          continue;
        }
        if (!item.localPath) continue;
        if (!existsSync(item.localPath)) {
          return {
            ok: false,
            errorMessage: `找不到本地素材文件：${item.name ?? item.localPath}`,
          };
        }
        const uploaded = await uploadLocalFileToCloudAsset({
          lumiCloud,
          workspaceId: card.workspaceId,
          localPath: item.localPath,
          allowedRoots: allowedRoots.length > 0 ? allowedRoots : [item.localPath],
          kind: item.kind,
          tags: ["桌面端发布"],
        });
        item.assetId = uploaded.id;
        item.url = uploaded.url;
        item.bytes = uploaded.bytes;
        item.width = uploaded.width;
        item.height = uploaded.height;
        item.durationSec = uploaded.durationSec;
        payloadDirty = true;
        cloudMedia.push({
          assetId: uploaded.id,
          url: uploaded.url,
          kind: uploaded.kind,
          name: uploaded.name,
          bytes: uploaded.bytes,
          width: uploaded.width,
          height: uploaded.height,
          durationSec: uploaded.durationSec,
        });
      }

      // 3. 若有本地自定义封面且尚未上传，直传封面图
      let finalCoverUrl: string | null = isHttpUrl(payload.coverUrl) ? payload.coverUrl : null;
      const coverLocalPath =
        typeof payload.coverLocalPath === "string" && payload.coverLocalPath.trim()
          ? payload.coverLocalPath.trim()
          : null;
      if (!finalCoverUrl && coverLocalPath) {
        if (!existsSync(coverLocalPath)) {
          return { ok: false, errorMessage: `找不到本地封面文件：${coverLocalPath}` };
        }
        const uploadedCover = await uploadLocalFileToCloudAsset({
          lumiCloud,
          workspaceId: card.workspaceId,
          localPath: coverLocalPath,
          allowedRoots: allowedRoots.length > 0 ? allowedRoots : [coverLocalPath],
          kind: "image",
          tags: ["封面"],
        });
        finalCoverUrl = uploadedCover.url;
        payload.coverUrl = uploadedCover.url;
        payloadDirty = true;
      }

      if (payloadDirty && this.deps?.sqlite) {
        patchApprovalRecord(this.deps.sqlite, {
          id: card.id,
          frozenPayload: { ...payload, targets: resolvedTargets },
        });
      }

      // 4. 先建云端待签核卡（POST /api/workspaces/:wsId/approvals）并立即把 cloudApprovalId 落本地 SQLite，
      // 再调带乐观锁与幂等键保护的 POST /api/approvals/:cloudId/sign 执行发布；
      // 即使网络超时/断连后重试也不会重复建卡或重复发帖。
      const existingResObj =
        card.result && typeof card.result === "object"
          ? (card.result as { cloudApprovalId?: unknown; cloudVersion?: unknown })
          : null;
      let cloudApprovalId =
        typeof existingResObj?.cloudApprovalId === "string" ? existingResObj.cloudApprovalId : null;
      let cloudVersion =
        typeof existingResObj?.cloudVersion === "number" ? existingResObj.cloudVersion : 1;

      if (!cloudApprovalId) {
        const bodyText =
          typeof payload.body === "string" && payload.body.trim()
            ? payload.body
            : typeof payload.caption === "string"
              ? payload.caption
              : "";
        const createBody = {
          ...(typeof payload.title === "string" && payload.title.trim()
            ? { title: payload.title.trim() }
            : {}),
          body: bodyText,
          hashtags: Array.isArray(payload.hashtags)
            ? payload.hashtags.filter((h): h is string => typeof h === "string")
            : [],
          media: cloudMedia,
          coverUrl: finalCoverUrl,
          scheduleAt:
            typeof payload.scheduleAt === "string" && payload.scheduleAt.trim()
              ? payload.scheduleAt.trim()
              : null,
          ...(typeof payload.why === "string" && payload.why.trim()
            ? { why: payload.why.trim() }
            : {}),
          targets: resolvedTargets,
        };

        const createEncoded = new TextEncoder().encode(JSON.stringify(createBody));
        const createRes = await lumiCloud.proxyRequest({
          method: "POST",
          apiPath: `workspaces/${encodeURIComponent(card.workspaceId)}/approvals`,
          body: createEncoded.buffer,
          contentType: "application/json",
        });
        const createText = new TextDecoder("utf-8").decode(createRes.body);
        let createdCloud: CloudApprovalResponse | null = null;
        try {
          createdCloud = JSON.parse(createText) as CloudApprovalResponse;
        } catch {
          createdCloud = null;
        }
        if (createRes.status < 200 || createRes.status >= 300 || !createdCloud?.id) {
          if (createRes.status === 404) {
            return {
              ok: false,
              errorMessage:
                "云端服务尚未发布创建签核接口（POST /api/workspaces/:id/approvals），请先更新云端控制面后再重试。",
            };
          }
          return {
            ok: false,
            errorMessage:
              createdCloud?.error ||
              `创建云端发布单失败 (${createRes.status}): ${createText.slice(0, 260)}`,
          };
        }

        cloudApprovalId = createdCloud.id;
        cloudVersion = createdCloud.version ?? 1;

        // 立刻持久化 cloudApprovalId，后续即使 sign 阶段网络异常也绝不会重复建单重发
        if (this.deps?.sqlite) {
          patchApprovalRecord(this.deps.sqlite, {
            id: card.id,
            result: {
              cloudApprovalId,
              cloudStatus: createdCloud.status,
              cloudVersion,
              targets: [],
            },
          });
        }
      }

      const signEncoded = new TextEncoder().encode(JSON.stringify({ version: cloudVersion }));
      const res = await lumiCloud.proxyRequest({
        method: "POST",
        apiPath: `approvals/${encodeURIComponent(cloudApprovalId)}/sign`,
        body: signEncoded.buffer,
        contentType: "application/json",
      });
      const respText = new TextDecoder("utf-8").decode(res.body);
      let parsed: CloudApprovalResponse | null = null;
      try {
        parsed = JSON.parse(respText) as CloudApprovalResponse;
      } catch {
        parsed = null;
      }

      if (res.status < 200 || res.status >= 300 || !parsed) {
        return {
          ok: false,
          errorMessage:
            parsed?.error || `云端发布接口返回 ${res.status}: ${respText.slice(0, 260)}`,
        };
      }

      const normalizedResult = {
        cloudApprovalId: parsed.id,
        cloudStatus: parsed.status,
        cloudVersion: parsed.version,
        targets: parsed.result?.targets ?? [],
        summary: parsed.result?.summary,
      };

      if (parsed.status === "failed") {
        const firstErr =
          parsed.result?.targets?.find((t) => t.error)?.error ||
          parsed.result?.summary ||
          "部分或全部账号发布失败";
        // 先写回 cloudApprovalId 和逐账号结果，方便前端卡片展示并支持针对失败账号重试
        if (this.deps?.sqlite) {
          patchApprovalRecord(this.deps.sqlite, {
            id: card.id,
            result: normalizedResult,
          });
        }
        return {
          ok: false,
          result: normalizedResult,
          errorMessage: firstErr,
        };
      }

      return {
        ok: true,
        result: normalizedResult,
      };
    } catch (err) {
      return {
        ok: false,
        errorMessage: err instanceof Error ? err.message : String(err),
      };
    }
  }
}
