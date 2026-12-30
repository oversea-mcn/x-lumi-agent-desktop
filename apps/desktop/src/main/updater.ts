import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { app, BrowserWindow } from "electron";
import { autoUpdater, type ProgressInfo, type UpdateInfo } from "electron-updater";

export type UpdateStage =
  | "idle"
  | "checking"
  | "available"
  | "downloading"
  | "downloaded"
  | "up-to-date"
  | "error"
  | "unsupported";

export interface UpdateStatus {
  stage: UpdateStage;
  currentVersion: string;
  latestVersion: string | null;
  progress: number | null;
  releaseNotes: string | null;
  releaseUrl: string | null;
  error: string | null;
  manualDownloadOnly: boolean;
  checkedAt: number | null;
}

const INITIAL_CHECK_DELAY_MS = 8_000;
const PERIODIC_CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;
export const DOWNLOAD_PAGE_URL = "https://download.solomcn.com";

export function isWindowsPortableBuild(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return platform === "win32" && Boolean(env.PORTABLE_EXECUTABLE_DIR);
}

export function normalizeReleaseNotes(raw: UpdateInfo["releaseNotes"]): string | null {
  if (!raw) return null;
  if (typeof raw === "string") {
    const cleaned = raw
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    return cleaned ? cleaned.slice(0, 600) : null;
  }
  if (Array.isArray(raw)) {
    const joined = raw
      .map((item) => {
        const note = typeof item?.note === "string" ? item.note : "";
        return note
          .replace(/<[^>]+>/g, " ")
          .replace(/\s+/g, " ")
          .trim();
      })
      .filter(Boolean)
      .join("\n");
    return joined ? joined.slice(0, 600) : null;
  }
  return null;
}

export function isMacUnsignedSignatureError(message: string): boolean {
  const lower = message.toLowerCase();
  return (
    lower.includes("code signature") ||
    lower.includes("codesign") ||
    lower.includes("could not get code signature") ||
    lower.includes("shipit") ||
    lower.includes("signature validation")
  );
}

export function buildGitHubReleaseUrl(
  repoSlug: string | undefined,
  version: string | null,
): string | null {
  if (!repoSlug || !/^[^/\s]+\/[^/\s]+$/.test(repoSlug)) return null;
  if (version) {
    const tag = version.startsWith("v") ? version : `v${version}`;
    return `https://github.com/${repoSlug}/releases/tag/${encodeURIComponent(tag)}`;
  }
  return `https://github.com/${repoSlug}/releases/latest`;
}

export function parseGitHubRepoFromUpdateYml(raw: string): string | undefined {
  const owner = /^\s*owner:\s*['"]?([^'"\s#]+)['"]?/m.exec(raw)?.[1];
  const repo = /^\s*repo:\s*['"]?([^'"\s#]+)['"]?/m.exec(raw)?.[1];
  return owner && repo ? `${owner}/${repo}` : undefined;
}

function readPackagedRepoSlug(): string | undefined {
  try {
    const file = join(process.resourcesPath, "app-update.yml");
    if (!existsSync(file)) return undefined;
    return parseGitHubRepoFromUpdateYml(readFileSync(file, "utf8"));
  } catch {
    return undefined;
  }
}

export class DesktopAutoUpdater {
  private status: UpdateStatus;
  private initialTimer: ReturnType<typeof setTimeout> | null = null;
  private periodicTimer: ReturnType<typeof setInterval> | null = null;
  private initialized = false;
  private readonly onBeforeQuitInstall: () => void;
  private readonly repoSlug?: string;
  private readonly isPortable: boolean;

  constructor(opts: {
    onBeforeQuitInstall: () => void;
    repoSlug?: string;
    isPortable?: boolean;
  }) {
    this.onBeforeQuitInstall = opts.onBeforeQuitInstall;
    this.repoSlug = opts.repoSlug ?? readPackagedRepoSlug();
    this.isPortable = opts.isPortable ?? isWindowsPortableBuild();
    this.status = {
      stage: app.isPackaged ? "idle" : "unsupported",
      currentVersion: app.getVersion(),
      latestVersion: null,
      progress: null,
      releaseNotes: null,
      releaseUrl: buildGitHubReleaseUrl(this.repoSlug, null) ?? DOWNLOAD_PAGE_URL,
      error: null,
      manualDownloadOnly: this.isPortable,
      checkedAt: null,
    };
  }

  getStatus(): UpdateStatus {
    return { ...this.status };
  }

  private setStatus(patch: Partial<UpdateStatus>): UpdateStatus {
    this.status = { ...this.status, ...patch };
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) {
        win.webContents.send("lumi:updateStatus", this.status);
      }
    }
    return this.getStatus();
  }

  start(): void {
    if (this.initialized) return;
    this.initialized = true;

    if (!app.isPackaged) {
      this.setStatus({ stage: "unsupported" });
      return;
    }

    autoUpdater.autoDownload = !this.isPortable;
    autoUpdater.autoInstallOnAppQuit = !this.isPortable;
    autoUpdater.allowPrerelease = this.status.currentVersion.includes("-");

    autoUpdater.on("checking-for-update", () => {
      this.setStatus({
        stage: "checking",
        error: null,
        manualDownloadOnly: this.isPortable,
      });
    });

    autoUpdater.on("update-available", (info: UpdateInfo) => {
      this.setStatus({
        stage: "available",
        latestVersion: info.version,
        progress: this.isPortable ? null : 0,
        releaseNotes: normalizeReleaseNotes(info.releaseNotes),
        releaseUrl: buildGitHubReleaseUrl(this.repoSlug, info.version) ?? DOWNLOAD_PAGE_URL,
        error: null,
        manualDownloadOnly: this.isPortable,
        checkedAt: Date.now(),
      });
    });

    autoUpdater.on("update-not-available", (info: UpdateInfo) => {
      this.setStatus({
        stage: "up-to-date",
        latestVersion: info.version ?? this.status.currentVersion,
        progress: null,
        error: null,
        manualDownloadOnly: this.isPortable,
        checkedAt: Date.now(),
      });
    });

    autoUpdater.on("download-progress", (p: ProgressInfo) => {
      const pct = Number.isFinite(p.percent)
        ? Math.max(0, Math.min(100, Math.round(p.percent)))
        : 0;
      this.setStatus({
        stage: "downloading",
        progress: pct,
        error: null,
      });
    });

    autoUpdater.on("update-downloaded", (info: UpdateInfo) => {
      this.setStatus({
        stage: "downloaded",
        latestVersion: info.version,
        progress: 100,
        releaseNotes: normalizeReleaseNotes(info.releaseNotes),
        releaseUrl: buildGitHubReleaseUrl(this.repoSlug, info.version) ?? DOWNLOAD_PAGE_URL,
        error: null,
        manualDownloadOnly: false,
        checkedAt: Date.now(),
      });
    });

    autoUpdater.on("error", (err: Error) => {
      const rawMsg = err?.message ?? String(err);
      const isMacSig = process.platform === "darwin" && isMacUnsignedSignatureError(rawMsg);
      this.setStatus({
        stage: "error",
        progress: null,
        error: isMacSig ? "请下载新安装包覆盖安装" : "检查更新失败，请稍后重试",
        manualDownloadOnly: isMacSig || this.isPortable,
        releaseUrl:
          buildGitHubReleaseUrl(this.repoSlug, this.status.latestVersion) ?? DOWNLOAD_PAGE_URL,
        checkedAt: Date.now(),
      });
    });

    this.initialTimer = setTimeout(() => {
      void this.checkForUpdates();
    }, INITIAL_CHECK_DELAY_MS);

    this.periodicTimer = setInterval(() => {
      if (this.status.stage !== "downloading" && this.status.stage !== "downloaded") {
        void this.checkForUpdates();
      }
    }, PERIODIC_CHECK_INTERVAL_MS);
  }

  async checkForUpdates(): Promise<UpdateStatus> {
    if (!app.isPackaged) {
      return this.setStatus({
        stage: "unsupported",
        checkedAt: Date.now(),
      });
    }
    if (this.status.stage === "checking" || this.status.stage === "downloading") {
      return this.getStatus();
    }
    try {
      await autoUpdater.checkForUpdates();
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : String(err);
      const isMacSig = process.platform === "darwin" && isMacUnsignedSignatureError(rawMsg);
      this.setStatus({
        stage: "error",
        progress: null,
        error: isMacSig ? "请下载新安装包覆盖安装" : "检查更新失败，请稍后重试",
        manualDownloadOnly: isMacSig || this.isPortable,
        releaseUrl:
          buildGitHubReleaseUrl(this.repoSlug, this.status.latestVersion) ?? DOWNLOAD_PAGE_URL,
        checkedAt: Date.now(),
      });
    }
    return this.getStatus();
  }

  async downloadUpdate(): Promise<UpdateStatus> {
    if (!app.isPackaged || this.isPortable) return this.getStatus();
    try {
      await autoUpdater.downloadUpdate();
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : String(err);
      this.setStatus({
        stage: "error",
        progress: null,
        error: rawMsg || "下载更新失败",
      });
    }
    return this.getStatus();
  }

  quitAndInstall(): { ok: boolean; error?: string } {
    if (!app.isPackaged) {
      return { ok: false, error: "开发模式不支持安装更新" };
    }
    if (this.isPortable) {
      return { ok: false, error: "便携版请下载新版本替换" };
    }
    if (this.status.stage !== "downloaded") {
      return { ok: false, error: "更新包尚未下载完成" };
    }
    try {
      // 先优雅停止本机与 WSL Daemon 子进程，避免 Windows 安装程序覆盖文件被占用
      this.onBeforeQuitInstall();
      autoUpdater.quitAndInstall(false, true);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : "启动安装程序失败" };
    }
  }

  stop(): void {
    if (this.initialTimer) {
      clearTimeout(this.initialTimer);
      this.initialTimer = null;
    }
    if (this.periodicTimer) {
      clearInterval(this.periodicTimer);
      this.periodicTimer = null;
    }
  }
}
