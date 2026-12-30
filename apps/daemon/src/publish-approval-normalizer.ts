import { existsSync, statSync } from "node:fs";
import { basename, extname, resolve } from "node:path";
import { assertPathWithinRoots } from "@lumi-desktop/sandbox";
import type {
  LocalPreflightWarn,
  LocalPublishMediaItem,
  LocalPublishTarget,
  WorkspaceDto,
} from "@lumi-desktop/shared";
import { reviewContent } from "@lumi-desktop/tools-lumi";
import type { LumiCloudAccountStore } from "./lumi-cloud.ts";

export interface NormalizedPublishPayload {
  title?: string;
  body: string;
  hashtags: string[];
  media: LocalPublishMediaItem[];
  coverLocalPath?: string | null;
  coverUrl?: string | null;
  scheduleAt?: string | null;
  why?: string;
  targets: LocalPublishTarget[];
  preflightWarns?: LocalPreflightWarn[];
  /** 保留向后兼容字段，便于旧代码/单测读取 */
  platforms: string[];
  caption: string;
  mediaPaths: string[];
}

const VIDEO_EXTS = new Set([".mp4", ".mov", ".mkv", ".webm", ".m4v", ".avi"]);
const IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".heic"]);
const DOC_EXTS = new Set([".pdf", ".doc", ".docx", ".ppt", ".pptx"]);

export function inferLocalMediaKind(pathOrUrl: string): "video" | "image" | "document" {
  const clean = pathOrUrl.split("?")[0]?.split("#")[0] ?? pathOrUrl;
  const ext = extname(clean).toLowerCase();
  if (VIDEO_EXTS.has(ext)) return "video";
  if (DOC_EXTS.has(ext)) return "document";
  if (IMAGE_EXTS.has(ext)) return "image";
  return "image";
}

function isHttpUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
}

export function resolveSafeWorkspacePath(
  rawPath: string,
  ws: Pick<WorkspaceDto, "rootDir" | "extraMountDirs">,
): string {
  const trimmed = rawPath.trim();
  const candidate = resolve(ws.rootDir, trimmed);
  return assertPathWithinRoots(candidate, [ws.rootDir, ...ws.extraMountDirs]);
}

function normalizeHashtag(raw: string): string {
  return raw.trim().replace(/^#+/, "");
}

function normalizePlatformName(raw: string): string {
  const low = raw.trim().toLowerCase();
  if (low === "twitter") return "x";
  return low;
}

export async function normalizeProposePublishInput(input: {
  rawArgs: Record<string, unknown>;
  workspace: Pick<WorkspaceDto, "id" | "rootDir" | "extraMountDirs">;
  lumiCloud?: LumiCloudAccountStore;
}): Promise<
  { ok: true; payload: NormalizedPublishPayload; summary: string } | { ok: false; error: string }
> {
  const { rawArgs, workspace, lumiCloud } = input;

  const titleRaw = typeof rawArgs.title === "string" ? rawArgs.title.trim() : "";
  const bodyRaw =
    typeof rawArgs.body === "string" && rawArgs.body.trim().length > 0
      ? rawArgs.body.trim()
      : typeof rawArgs.caption === "string"
        ? rawArgs.caption.trim()
        : "";
  const hashtags = Array.isArray(rawArgs.hashtags)
    ? [
        ...new Set(
          rawArgs.hashtags
            .filter((h): h is string => typeof h === "string")
            .map(normalizeHashtag)
            .filter(Boolean),
        ),
      ]
    : [];

  const scheduleAtRaw =
    typeof rawArgs.scheduleAt === "string"
      ? rawArgs.scheduleAt.trim()
      : typeof rawArgs.scheduledAt === "string"
        ? rawArgs.scheduledAt.trim()
        : "";
  const scheduleAt = scheduleAtRaw || null;
  const why =
    typeof rawArgs.why === "string" && rawArgs.why.trim() ? rawArgs.why.trim() : undefined;

  // 1. 解析媒体列表（支持 media[] 对象数组、media[] 字符串数组、或 mediaPaths[] 本地路径数组）
  const media: LocalPublishMediaItem[] = [];
  const seenMediaKeys = new Set<string>();

  const pushMediaEntry = (entry: unknown): string | null => {
    if (typeof entry === "string") {
      const s = entry.trim();
      if (!s) return null;
      if (isHttpUrl(s)) {
        if (seenMediaKeys.has(s)) return null;
        seenMediaKeys.add(s);
        media.push({ url: s, kind: inferLocalMediaKind(s), name: basename(s.split("?")[0] ?? s) });
        return null;
      }
      let safePath: string;
      try {
        safePath = resolveSafeWorkspacePath(s, workspace);
      } catch (err) {
        return err instanceof Error ? err.message : `素材路径不在授权目录内: ${s}`;
      }
      if (!existsSync(safePath)) {
        return `找不到本地素材文件: ${s}`;
      }
      if (seenMediaKeys.has(safePath)) return null;
      seenMediaKeys.add(safePath);
      const st = statSync(safePath);
      media.push({
        localPath: safePath,
        kind: inferLocalMediaKind(safePath),
        name: basename(safePath),
        bytes: st.size,
      });
      return null;
    }

    if (entry && typeof entry === "object") {
      const rec = entry as Record<string, unknown>;
      const localPathRaw =
        typeof rec.localPath === "string"
          ? rec.localPath.trim()
          : typeof rec.path === "string"
            ? rec.path.trim()
            : "";
      const urlRaw = typeof rec.url === "string" ? rec.url.trim() : "";
      if (localPathRaw) {
        let safePath: string;
        try {
          safePath = resolveSafeWorkspacePath(localPathRaw, workspace);
        } catch (err) {
          return err instanceof Error ? err.message : `素材路径不在授权目录内: ${localPathRaw}`;
        }
        if (!existsSync(safePath)) {
          return `找不到本地素材文件: ${localPathRaw}`;
        }
        if (seenMediaKeys.has(safePath)) return null;
        seenMediaKeys.add(safePath);
        const st = statSync(safePath);
        const explicitKind =
          rec.kind === "video" || rec.kind === "image" || rec.kind === "document"
            ? rec.kind
            : inferLocalMediaKind(safePath);
        media.push({
          localPath: safePath,
          ...(urlRaw && isHttpUrl(urlRaw) ? { url: urlRaw } : {}),
          ...(typeof rec.assetId === "string" && rec.assetId ? { assetId: rec.assetId } : {}),
          kind: explicitKind,
          name:
            typeof rec.name === "string" && rec.name.trim() ? rec.name.trim() : basename(safePath),
          bytes: st.size,
        });
        return null;
      }
      if (urlRaw && isHttpUrl(urlRaw)) {
        if (seenMediaKeys.has(urlRaw)) return null;
        seenMediaKeys.add(urlRaw);
        const explicitKind =
          rec.kind === "video" || rec.kind === "image" || rec.kind === "document"
            ? rec.kind
            : inferLocalMediaKind(urlRaw);
        media.push({
          ...(typeof rec.assetId === "string" && rec.assetId ? { assetId: rec.assetId } : {}),
          url: urlRaw,
          kind: explicitKind,
          name:
            typeof rec.name === "string" && rec.name.trim()
              ? rec.name.trim()
              : basename(urlRaw.split("?")[0] ?? urlRaw),
        });
      }
    }
    return null;
  };

  if (Array.isArray(rawArgs.media)) {
    for (const item of rawArgs.media) {
      const err = pushMediaEntry(item);
      if (err) return { ok: false, error: err };
    }
  }
  if (Array.isArray(rawArgs.mediaPaths)) {
    for (const p of rawArgs.mediaPaths) {
      const err = pushMediaEntry(p);
      if (err) return { ok: false, error: err };
    }
  }

  // 2. 解析自定义封面（支持 coverPath / coverLocalPath / coverUrl）
  let coverLocalPath: string | null = null;
  let coverUrl: string | null = null;
  const rawCoverPath =
    typeof rawArgs.coverPath === "string"
      ? rawArgs.coverPath.trim()
      : typeof rawArgs.coverLocalPath === "string"
        ? rawArgs.coverLocalPath.trim()
        : "";
  if (rawCoverPath) {
    if (isHttpUrl(rawCoverPath)) {
      coverUrl = rawCoverPath;
    } else {
      let safeCover: string;
      try {
        safeCover = resolveSafeWorkspacePath(rawCoverPath, workspace);
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : `封面路径不在授权目录内: ${rawCoverPath}`,
        };
      }
      if (!existsSync(safeCover)) {
        return { ok: false, error: `找不到本地封面文件: ${rawCoverPath}` };
      }
      coverLocalPath = safeCover;
    }
  }
  if (typeof rawArgs.coverUrl === "string" && isHttpUrl(rawArgs.coverUrl.trim())) {
    coverUrl = rawArgs.coverUrl.trim();
  }

  // 3. 解析目标账号（优先 targets[]，兼容 platforms[] 自动匹配云端绑定账号）
  const cloudConns = lumiCloud?.isSignedIn()
    ? (await lumiCloud.fetchWorkspaceConnections(workspace.id)).filter((c) => !c.disabled)
    : [];
  const cloudConnById = new Map(cloudConns.map((c) => [c.connectionId, c]));

  const targets: LocalPublishTarget[] = [];
  const preflightWarns: LocalPreflightWarn[] = [];

  if (Array.isArray(rawArgs.targets) && rawArgs.targets.length > 0) {
    for (const rawTarget of rawArgs.targets) {
      if (!rawTarget || typeof rawTarget !== "object") continue;
      const t = rawTarget as Record<string, unknown>;
      const platform = typeof t.platform === "string" ? normalizePlatformName(t.platform) : "";
      if (!platform) continue;
      let connectionId = typeof t.connectionId === "string" ? t.connectionId.trim() : "";
      let handle = typeof t.handle === "string" ? t.handle.trim() : "";
      const matched = connectionId
        ? cloudConnById.get(connectionId)
        : cloudConns.find((c) => normalizePlatformName(c.platform) === platform);
      if (matched) {
        connectionId = matched.connectionId;
        if (!handle) {
          handle = matched.username
            ? `@${matched.username.replace(/^@/, "")}`
            : matched.displayName;
        }
      }
      if (!connectionId) {
        connectionId = `unbound:${platform}`;
        preflightWarns.push({
          code: "account_unbound",
          level: "warn",
          platform,
          message: `${platform} 暂未匹配到已授权账号，签字发布前请确认该平台已在「账号」页绑定`,
        });
      }
      targets.push({
        connectionId,
        platform,
        ...(handle ? { handle } : {}),
        ...(typeof t.title === "string" && t.title.trim() ? { title: t.title.trim() } : {}),
        ...(typeof t.body === "string" ? { body: t.body } : {}),
        ...(Array.isArray(t.hashtags)
          ? {
              hashtags: t.hashtags
                .filter((h): h is string => typeof h === "string")
                .map(normalizeHashtag)
                .filter(Boolean),
            }
          : {}),
        ...(t.scheduleAt === null || typeof t.scheduleAt === "string"
          ? { scheduleAt: t.scheduleAt }
          : {}),
        ...(t.options && typeof t.options === "object" && !Array.isArray(t.options)
          ? { options: t.options as Record<string, unknown> }
          : {}),
      });
    }
  } else if (Array.isArray(rawArgs.platforms) && rawArgs.platforms.length > 0) {
    const uniquePlats = [
      ...new Set(
        rawArgs.platforms
          .filter((p): p is string => typeof p === "string")
          .map(normalizePlatformName)
          .filter(Boolean),
      ),
    ];
    for (const plat of uniquePlats) {
      const matchedList = cloudConns.filter((c) => normalizePlatformName(c.platform) === plat);
      const first = matchedList[0];
      if (first) {
        targets.push({
          connectionId: first.connectionId,
          platform: plat,
          handle: first.username ? `@${first.username.replace(/^@/, "")}` : first.displayName,
        });
      } else {
        targets.push({
          connectionId: `unbound:${plat}`,
          platform: plat,
        });
        preflightWarns.push({
          code: "account_unbound",
          level: "warn",
          platform: plat,
          message: `${plat} 暂未匹配到已授权账号，签字发布前请确认该平台已在「账号」页绑定`,
        });
      }
    }
  }

  if (targets.length === 0) {
    return { ok: false, error: "缺少目标账号或平台（targets / platforms）" };
  }
  if (!bodyRaw && !titleRaw && media.length === 0) {
    return { ok: false, error: "发布内容不能为空（请至少提供正文或素材）" };
  }

  // 4. 自动做一遍本地合规体检，把告警挂到 preflightWarns
  for (const t of targets) {
    const review = reviewContent({
      platform: t.platform,
      title: t.title ?? (titleRaw || undefined),
      body: t.body ?? bodyRaw,
      hashtags: t.hashtags ?? hashtags,
    });
    for (const f of review.findings) {
      preflightWarns.push({
        code: f.category,
        level: f.severity === "high" ? "block" : "warn",
        platform: t.platform,
        connectionId: t.connectionId,
        message: `${t.platform}: ${f.detail}`,
      });
    }
  }

  const platforms = [...new Set(targets.map((t) => t.platform))];
  const mediaPaths = media.map((m) => m.localPath ?? m.url ?? "").filter((s) => s.length > 0);

  const payload: NormalizedPublishPayload = {
    ...(titleRaw ? { title: titleRaw } : {}),
    body: bodyRaw || titleRaw,
    hashtags,
    media,
    coverLocalPath,
    coverUrl,
    scheduleAt,
    ...(why ? { why } : {}),
    targets,
    ...(preflightWarns.length > 0 ? { preflightWarns } : {}),
    platforms,
    caption: bodyRaw || titleRaw,
    mediaPaths,
  };

  const summaryRaw = typeof rawArgs.summary === "string" ? rawArgs.summary.trim() : "";
  const summary =
    summaryRaw ||
    `发布到 ${targets.map((t) => (t.handle ? `${t.platform}(${t.handle})` : t.platform)).join("、")}：${(titleRaw || bodyRaw).slice(0, 40)}`;

  return { ok: true, payload, summary };
}
