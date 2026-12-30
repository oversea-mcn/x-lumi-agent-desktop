import type { PublishApprovalCardAdapter } from "@/components/chat/publish-approval-card";
import type { ApprovalRecord, PublishMediaItem, PublishPayload, PublishTarget } from "@/lib/api";
import { type ApprovalItem, daemonApi, getDaemonBaseUrlSnapshot } from "./daemon.ts";

const VIDEO_EXT_RE = /\.(mp4|mov|mkv|webm|m4v|avi)$/i;
const DOC_EXT_RE = /\.(pdf|docx?|pptx?)$/i;

function inferKindFromPath(pathOrUrl: string): "image" | "video" | "document" {
  const clean = pathOrUrl.split("?")[0] ?? pathOrUrl;
  if (VIDEO_EXT_RE.test(clean)) return "video";
  if (DOC_EXT_RE.test(clean)) return "document";
  return "image";
}

function buildLocalMediaUrl(workspaceId: string, localPath: string): string {
  const base = getDaemonBaseUrlSnapshot();
  return `${base}/api/workspaces/${encodeURIComponent(workspaceId)}/media/file?path=${encodeURIComponent(localPath)}`;
}

function extractLocalPathFromMediaUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    if (parsed.pathname.endsWith("/media/file")) {
      const p = parsed.searchParams.get("path");
      return p?.trim() || null;
    }
  } catch {
    // 非 URL
  }
  return null;
}

function fileBasename(p: string): string {
  const parts = p.split(/[\\/]/);
  return parts[parts.length - 1] || p;
}

/** 把本地 SQLite 签核记录转换为 PublishApprovalCard 所需的标准 ApprovalRecord。 */
export function localApprovalToRecord(item: ApprovalItem): ApprovalRecord {
  const fp = item.frozenPayload ?? {};
  const media: PublishMediaItem[] = [];

  if (Array.isArray(fp.media) && fp.media.length > 0) {
    for (const m of fp.media) {
      const url = m.url || (m.localPath ? buildLocalMediaUrl(item.workspaceId, m.localPath) : "");
      if (!url) continue;
      media.push({
        ...(m.assetId ? { assetId: m.assetId } : {}),
        url,
        kind: m.kind,
        name: m.name ?? (m.localPath ? fileBasename(m.localPath) : undefined),
      });
    }
  } else if (Array.isArray(fp.mediaPaths) && fp.mediaPaths.length > 0) {
    for (const p of fp.mediaPaths) {
      const isHttp = /^https?:\/\//i.test(p);
      media.push({
        url: isHttp ? p : buildLocalMediaUrl(item.workspaceId, p),
        kind: inferKindFromPath(p),
        name: fileBasename(p),
      });
    }
  }

  const targets: PublishTarget[] =
    Array.isArray(fp.targets) && fp.targets.length > 0
      ? fp.targets
      : (fp.platforms ?? []).map((plat) => ({
          connectionId: `unbound:${plat}`,
          platform: plat,
        }));

  const coverUrl =
    fp.coverUrl ||
    (fp.coverLocalPath ? buildLocalMediaUrl(item.workspaceId, fp.coverLocalPath) : null);

  const payload: PublishPayload = {
    ...(fp.title ? { title: fp.title } : {}),
    body: fp.body ?? fp.caption ?? "",
    hashtags: Array.isArray(fp.hashtags) ? fp.hashtags : [],
    media,
    coverUrl,
    scheduleAt: fp.scheduleAt ?? null,
    ...(fp.why ? { why: fp.why } : {}),
    targets,
    ...(Array.isArray(fp.preflightWarns) && fp.preflightWarns.length > 0
      ? { preflightWarns: fp.preflightWarns }
      : {}),
  };

  const resultTargets = Array.isArray(item.result?.targets) ? item.result.targets : [];
  const resultSummary =
    item.result?.summary ??
    (item.status === "failed" ? (item.errorMessage ?? undefined) : undefined);

  return {
    id: item.id,
    tenantId: "local",
    workspaceId: item.workspaceId,
    conversationId: item.sessionId,
    runId: item.runId,
    kind: "publish",
    status: item.status,
    version: item.version,
    executionSeq: 1,
    payload,
    result:
      resultTargets.length > 0 || resultSummary
        ? {
            targets: resultTargets,
            ...(resultSummary ? { summary: resultSummary } : {}),
          }
        : null,
    signedBy: item.signedBy ?? null,
    signedAt: item.signedAt ? new Date(item.signedAt).toISOString() : null,
    rejectedBy: item.status === "rejected" ? "owner" : null,
    rejectedAt:
      item.status === "rejected" && item.updatedAt ? new Date(item.updatedAt).toISOString() : null,
    rejectReason: item.result?.rejectReason ?? null,
    createdAt: new Date(item.createdAt).toISOString(),
    updatedAt: new Date(item.updatedAt ?? item.createdAt).toISOString(),
  };
}

/** 供聊天流里的本地 PublishApprovalCard 使用的数据源适配器（签字前零上传 OSS，签字后走云端发布）。 */
export function createLocalPublishApprovalAdapter(
  onApprovalUpdated?: (item: ApprovalItem) => void,
): PublishApprovalCardAdapter {
  const wrap = (item: ApprovalItem): ApprovalRecord => {
    onApprovalUpdated?.(item);
    return localApprovalToRecord(item);
  };

  return {
    async get(approvalId, opts) {
      const res = await daemonApi.getApproval(approvalId, opts);
      return wrap(res.approval);
    },
    async edit(approvalId, payload, version) {
      const patch: Record<string, unknown> = { ...payload };
      if ("coverUrl" in payload) {
        const localPath = extractLocalPathFromMediaUrl(payload.coverUrl);
        if (localPath) {
          delete patch.coverUrl;
          patch.coverLocalPath = localPath;
        }
      }
      const res = await daemonApi.editApproval(approvalId, patch, version);
      return wrap(res.approval);
    },
    async sign(approvalId, version) {
      const res = await daemonApi.signApproval(approvalId, version ?? 1);
      return wrap(res.approval);
    },
    async reject(approvalId, reason, version) {
      const res = await daemonApi.rejectApproval(approvalId, version ?? 1, reason);
      return wrap(res.approval);
    },
    async retry(approvalId, version) {
      const res = await daemonApi.retryApproval(approvalId, version ?? 1);
      return wrap(res.approval);
    },
    async cancelSchedule(approvalId, opts) {
      const res = await daemonApi.cancelApprovalSchedule(approvalId, {
        connectionId: opts?.connectionId,
      });
      return wrap(res.approval);
    },
    async uploadCover(workspaceId, file) {
      const saved = await daemonApi.saveLocalCover(workspaceId, file);
      return { url: buildLocalMediaUrl(workspaceId, saved.localPath) };
    },
  };
}
