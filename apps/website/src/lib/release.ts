export type DesktopPlatformKey =
  | "mac-arm64"
  | "mac-x64"
  | "win-x64-setup"
  | "win-x64-portable"
  | "linux-x64";

export interface DesktopReleaseAsset {
  key: DesktopPlatformKey;
  label: string;
  sublabel: string;
  os: "macos" | "windows" | "linux";
  filename: string;
  downloadUrl: string;
  sizeBytes: number;
}

export interface DesktopReleaseInfo {
  repo: string;
  tag: string;
  version: string;
  publishedAt: string | null;
  releasePageUrl: string;
  notes: string | null;
  assets: DesktopReleaseAsset[];
  checksumUrl: string | null;
}

interface GitHubApiAsset {
  name?: unknown;
  browser_download_url?: unknown;
  size?: unknown;
}

interface GitHubApiRelease {
  tag_name?: unknown;
  html_url?: unknown;
  published_at?: unknown;
  body?: unknown;
  assets?: unknown;
}

const DEFAULT_GITHUB_REPO = "oversea-mcn/x-lumi-agent-desktop";

export function getDesktopGithubRepo(): string {
  const fromEnv =
    typeof import.meta !== "undefined"
      ? (import.meta.env?.VITE_GITHUB_REPO as string | undefined)?.trim()
      : undefined;
  if (fromEnv && /^[^/\s]+\/[^/\s]+$/.test(fromEnv)) return fromEnv;
  return DEFAULT_GITHUB_REPO;
}

export function getDesktopReleasesPageUrl(repo = getDesktopGithubRepo()): string {
  return `https://github.com/${repo}/releases`;
}

export function getDesktopRepoUrl(repo = getDesktopGithubRepo()): string {
  return `https://github.com/${repo}`;
}

function isSafeHttpsUrl(raw: unknown): raw is string {
  if (typeof raw !== "string") return false;
  try {
    const u = new URL(raw);
    return u.protocol === "https:";
  } catch {
    return false;
  }
}

const ASSET_MATCHERS: Array<{
  key: DesktopPlatformKey;
  os: "macos" | "windows" | "linux";
  label: string;
  sublabel: string;
  test: (lowerName: string) => boolean;
}> = [
  {
    key: "mac-arm64",
    os: "macos",
    label: "macOS (Apple Silicon)",
    sublabel: "M1 / M2 / M3 / M4 · DMG",
    test: (n) => n.endsWith(".dmg") && (n.includes("arm64") || n.includes("aarch64")),
  },
  {
    key: "mac-x64",
    os: "macos",
    label: "macOS (Intel)",
    sublabel: "x64 · DMG",
    test: (n) => n.endsWith(".dmg") && (n.includes("x64") || n.includes("intel")),
  },
  {
    key: "win-x64-setup",
    os: "windows",
    label: "Windows (安装版)",
    sublabel: "64 位 · Setup EXE",
    test: (n) => n.endsWith(".exe") && n.includes("setup"),
  },
  {
    key: "win-x64-portable",
    os: "windows",
    label: "Windows (绿色便携版)",
    sublabel: "64 位 · Portable EXE",
    test: (n) => n.endsWith(".exe") && n.includes("portable"),
  },
  {
    key: "linux-x64",
    os: "linux",
    label: "Linux (x64)",
    sublabel: "通用 AppImage",
    test: (n) => n.endsWith(".appimage"),
  },
];

/** 解析 GitHub Releases API 载荷为结构化多平台安装包清单（严格过滤非 HTTPS 链接）。 */
export function parseGitHubReleasePayload(
  repo: string,
  payload: unknown,
): DesktopReleaseInfo | null {
  if (!payload || typeof payload !== "object") return null;
  const rel = payload as GitHubApiRelease;
  const tag = typeof rel.tag_name === "string" ? rel.tag_name.trim() : "";
  if (!tag) return null;

  const rawAssets = Array.isArray(rel.assets) ? (rel.assets as GitHubApiAsset[]) : [];
  const byKey = new Map<DesktopPlatformKey, DesktopReleaseAsset>();
  let checksumUrl: string | null = null;

  for (const item of rawAssets) {
    const name = typeof item?.name === "string" ? item.name.trim() : "";
    const url = item?.browser_download_url;
    if (!name || !isSafeHttpsUrl(url)) continue;
    const lower = name.toLowerCase();
    if (lower === "sha256sums.txt") {
      checksumUrl = url;
      continue;
    }
    const sizeBytes =
      typeof item.size === "number" && Number.isFinite(item.size) && item.size >= 0 ? item.size : 0;
    for (const matcher of ASSET_MATCHERS) {
      if (!byKey.has(matcher.key) && matcher.test(lower)) {
        byKey.set(matcher.key, {
          key: matcher.key,
          label: matcher.label,
          sublabel: matcher.sublabel,
          os: matcher.os,
          filename: name,
          downloadUrl: url,
          sizeBytes,
        });
        break;
      }
    }
  }

  const orderedAssets = ASSET_MATCHERS.map((m) => byKey.get(m.key)).filter(
    (a): a is DesktopReleaseAsset => Boolean(a),
  );

  return {
    repo,
    tag,
    version: tag.replace(/^v/i, ""),
    publishedAt: typeof rel.published_at === "string" ? rel.published_at : null,
    releasePageUrl: isSafeHttpsUrl(rel.html_url)
      ? rel.html_url
      : `${getDesktopReleasesPageUrl(repo)}/tag/${encodeURIComponent(tag)}`,
    notes: typeof rel.body === "string" && rel.body.trim() ? rel.body.trim() : null,
    assets: orderedAssets,
    checksumUrl,
  };
}

/** 识别访问者偏好的安装包类型。 */
export function detectPreferredPlatform(userAgent: string, platform = ""): DesktopPlatformKey {
  const ua = `${userAgent} ${platform}`.toLowerCase();
  if (ua.includes("win")) return "win-x64-setup";
  if (ua.includes("mac") || ua.includes("darwin")) return "mac-arm64";
  if (ua.includes("linux") && !ua.includes("android")) return "linux-x64";
  return "mac-arm64";
}

export function formatAssetSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export type FetchReleaseResult =
  | { status: "ok"; release: DesktopReleaseInfo }
  | { status: "empty"; repo: string; releasesUrl: string }
  | { status: "error"; repo: string; releasesUrl: string; message: string };

export async function fetchLatestDesktopRelease(
  repo = getDesktopGithubRepo(),
  signal?: AbortSignal,
): Promise<FetchReleaseResult> {
  const releasesUrl = getDesktopReleasesPageUrl(repo);
  try {
    const res = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, {
      headers: { accept: "application/vnd.github+json" },
      signal,
    });
    if (res.status === 404) {
      return { status: "empty", repo, releasesUrl };
    }
    if (!res.ok) {
      return {
        status: "error",
        repo,
        releasesUrl,
        message: "暂时无法读取最新版本",
      };
    }
    const json = (await res.json()) as unknown;
    const parsed = parseGitHubReleasePayload(repo, json);
    if (!parsed) {
      return { status: "empty", repo, releasesUrl };
    }
    return { status: "ok", release: parsed };
  } catch (err) {
    if (signal?.aborted) {
      return { status: "error", repo, releasesUrl, message: "已取消" };
    }
    return {
      status: "error",
      repo,
      releasesUrl,
      message: err instanceof Error ? "网络连接 GitHub 失败，请稍后重试" : "无法获取版本信息",
    };
  }
}
