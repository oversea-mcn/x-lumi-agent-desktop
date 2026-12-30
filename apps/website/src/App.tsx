import { ArrowDownToLine, Check, ChevronDown, Copy, Loader2, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  type DesktopPlatformKey,
  type DesktopReleaseAsset,
  detectPreferredPlatform,
  type FetchReleaseResult,
  fetchLatestDesktopRelease,
  formatAssetSize,
  getDesktopGithubRepo,
  getDesktopReleasesPageUrl,
  getDesktopRepoUrl,
} from "./lib/release.ts";

const WEB_APP_URL = "https://www.solomcn.com";
const MAC_XATTR_CMD = 'xattr -cr "/Applications/Lumi Desktop.app"';

function AppleLogo({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className={className}>
      <path d="M16.365 12.64c-.022-2.203 1.801-3.266 1.883-3.318-1.028-1.503-2.626-1.703-3.192-1.727-1.352-.137-2.652.801-3.338.801-.697 0-1.758-.784-2.898-.762-1.484.022-2.861.868-3.623 2.198-1.555 2.695-.397 6.678 1.106 8.86.737 1.07 1.613 2.266 2.765 2.223 1.116-.044 1.537-.718 2.885-.718 1.344 0 1.727.718 2.896.695 1.2-.022 1.958-1.084 2.687-2.159.855-1.246 1.203-2.46 1.221-2.523-.027-.011-2.37-.91-2.392-3.57ZM14.17 6.174c.61-.745 1.023-1.773.91-2.804-.88.036-1.955.588-2.584 1.324-.56.647-1.056 1.698-.924 2.704.983.076 1.988-.498 2.598-1.224Z" />
    </svg>
  );
}

function WindowsLogo({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className={className}>
      <path d="M3 4.65 10.95 3.5v7.8H3V4.65Zm8.95-1.3L21 2v9.3h-9.05V3.35ZM3 12.25h7.95v7.85L3 18.95v-6.7Zm8.95 0H21v9.3l-9.05-1.3v-8Z" />
    </svg>
  );
}

function LinuxLogo({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      <rect x="3" y="4" width="18" height="16" rx="3" />
      <path d="m7.5 10 3 2.5-3 2.5" />
      <path d="M12.5 15h4" />
    </svg>
  );
}

function PlatformIcon({ os, className }: { os: DesktopReleaseAsset["os"]; className?: string }) {
  if (os === "macos") return <AppleLogo className={className} />;
  if (os === "windows") return <WindowsLogo className={className} />;
  return <LinuxLogo className={className} />;
}

function primaryCtaLabel(asset: DesktopReleaseAsset): string {
  if (asset.key === "mac-arm64") return "下载 macOS 版";
  if (asset.key === "mac-x64") return "下载 macOS (Intel)";
  if (asset.key === "win-x64-setup") return "下载 Windows 版";
  if (asset.key === "win-x64-portable") return "下载 Windows 便携版";
  return "下载 Linux 版";
}

function shortRowTitle(key: DesktopPlatformKey): { title: string; meta: string } {
  switch (key) {
    case "mac-arm64":
      return { title: "Apple Silicon", meta: "M1 – M4 · .dmg" };
    case "mac-x64":
      return { title: "Intel", meta: "x64 · .dmg" };
    case "win-x64-setup":
      return { title: "安装版", meta: "x64 · .exe" };
    case "win-x64-portable":
      return { title: "便携版", meta: "x64 · 免安装" };
    case "linux-x64":
      return { title: "AppImage", meta: "x64 · 通用" };
  }
}

const PLATFORM_GROUPS: Array<{
  os: DesktopReleaseAsset["os"];
  name: string;
  req: string;
}> = [
  { os: "macos", name: "macOS", req: "macOS 13+" },
  { os: "windows", name: "Windows", req: "Windows 10 / 11" },
  { os: "linux", name: "Linux", req: "x64 AppImage" },
];

export function App() {
  const repo = useMemo(() => getDesktopGithubRepo(), []);
  const releasesUrl = useMemo(() => getDesktopReleasesPageUrl(repo), [repo]);
  const repoUrl = useMemo(() => getDesktopRepoUrl(repo), [repo]);
  const preferredKey = useMemo(
    () =>
      typeof navigator !== "undefined"
        ? detectPreferredPlatform(navigator.userAgent, navigator.platform)
        : "mac-arm64",
    [],
  );

  const [loading, setLoading] = useState(true);
  const [result, setResult] = useState<FetchReleaseResult | null>(null);
  const [copiedCmd, setCopiedCmd] = useState(false);

  const loadRelease = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      const res = await fetchLatestDesktopRelease(repo, signal);
      if (!signal?.aborted) {
        setResult(res);
        setLoading(false);
      }
    },
    [repo],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadRelease(controller.signal);
    return () => controller.abort();
  }, [loadRelease]);

  const release = result?.status === "ok" ? result.release : null;
  const primaryAsset = useMemo(() => {
    if (!release || release.assets.length === 0) return null;
    return release.assets.find((a) => a.key === preferredKey) ?? release.assets[0] ?? null;
  }, [release, preferredKey]);

  const assetsByOs = useMemo(() => {
    const map: Record<DesktopReleaseAsset["os"], DesktopReleaseAsset[]> = {
      macos: [],
      windows: [],
      linux: [],
    };
    for (const a of release?.assets ?? []) {
      map[a.os].push(a);
    }
    return map;
  }, [release]);

  const handleCopyXattr = async () => {
    try {
      await navigator.clipboard.writeText(MAC_XATTR_CMD);
      setCopiedCmd(true);
      window.setTimeout(() => setCopiedCmd(false), 1800);
    } catch {
      // 忽略剪贴板权限拒绝
    }
  };

  return (
    <div className="hero-glow flex min-h-screen flex-col bg-background text-foreground">
      {/* 极简顶栏 */}
      <header className="mx-auto flex h-16 w-full max-w-4xl items-center justify-between px-6">
        <a href="/" className="flex items-center gap-2.5">
          <img src="/lumi-logo.png" alt="Lumi" className="size-6 rounded-md object-cover" />
          <span className="text-[14px] font-semibold tracking-tight text-foreground">
            Lumi Desktop
          </span>
        </a>

        <nav className="flex items-center gap-5 text-[13px] text-muted-foreground">
          <a href={WEB_APP_URL} className="transition-colors hover:text-foreground">
            官网
          </a>
          <a
            href={repoUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="transition-colors hover:text-foreground"
          >
            GitHub
          </a>
        </nav>
      </header>

      <main className="mx-auto flex w-full max-w-4xl flex-1 flex-col items-center px-6 pt-12 pb-20 sm:pt-16">
        {/* 居中 Hero */}
        <section className="flex flex-col items-center text-center">
          <img
            src="/lumi-logo.png"
            alt="Lumi Desktop"
            className="app-icon-shadow size-16 rounded-[18px] object-cover sm:size-[72px] sm:rounded-[20px]"
          />

          <h1 className="mt-7 text-3xl font-semibold tracking-[-0.025em] text-foreground sm:text-[42px] sm:leading-[1.12]">
            下载 Lumi Desktop
          </h1>

          <p className="mt-3 text-[15px] text-muted-foreground">海外社媒 AI 运营桌面工作台</p>

          {/* 主下载按钮 */}
          <div className="mt-8 flex flex-col items-center gap-3">
            {loading ? (
              <button
                type="button"
                disabled
                className="inline-flex h-11 items-center gap-2 rounded-full bg-primary/80 px-7 text-sm font-medium text-primary-foreground"
              >
                <Loader2 className="size-4 animate-spin" />
                <span>获取最新版本…</span>
              </button>
            ) : primaryAsset ? (
              <>
                <a
                  href={primaryAsset.downloadUrl}
                  className="inline-flex h-11 items-center gap-2.5 rounded-full bg-primary px-7 text-sm font-medium text-primary-foreground shadow-sm transition-all hover:opacity-92 active:scale-[0.99]"
                >
                  <PlatformIcon os={primaryAsset.os} className="size-4" />
                  <span>{primaryCtaLabel(primaryAsset)}</span>
                </a>
                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                  <a
                    href={release?.releasePageUrl ?? releasesUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="font-mono tabular-nums transition-colors hover:text-foreground"
                  >
                    {release?.tag}
                  </a>
                  <span>·</span>
                  <span>{primaryAsset.label}</span>
                  {primaryAsset.sizeBytes > 0 && (
                    <>
                      <span>·</span>
                      <span className="font-mono tabular-nums">
                        {formatAssetSize(primaryAsset.sizeBytes)}
                      </span>
                    </>
                  )}
                </div>
              </>
            ) : (
              <div className="flex items-center gap-2.5">
                <a
                  href={releasesUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex h-11 items-center gap-2 rounded-full bg-primary px-6 text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90"
                >
                  <ArrowDownToLine className="size-4" />
                  <span>前往 GitHub 下载</span>
                </a>
                <button
                  type="button"
                  onClick={() => void loadRelease()}
                  className="inline-flex h-11 cursor-pointer items-center gap-1.5 rounded-full border border-border bg-card px-4 text-sm font-medium text-foreground transition-colors hover:bg-accent"
                >
                  <RefreshCw className="size-3.5" />
                  <span>重试</span>
                </button>
              </div>
            )}

            {!loading && result?.status === "error" && (
              <p className="text-xs text-[var(--status-warn-fg)]">{result.message}</p>
            )}
          </div>
        </section>

        {/* 三平台分组卡片 */}
        {release && release.assets.length > 0 && (
          <section className="mt-14 w-full">
            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
              {PLATFORM_GROUPS.map((group) => {
                const items = assetsByOs[group.os];
                if (items.length === 0) return null;
                const isGroupRecommended = primaryAsset?.os === group.os;
                return (
                  <div
                    key={group.os}
                    className={`platform-card flex flex-col p-5 ${
                      isGroupRecommended ? "border-primary/35 ring-1 ring-primary/10" : ""
                    }`}
                  >
                    <div className="flex items-center justify-between pb-4">
                      <div className="flex items-center gap-2.5">
                        <span className="grid size-8 place-items-center rounded-lg bg-muted text-foreground">
                          <PlatformIcon os={group.os} className="size-4" />
                        </span>
                        <div>
                          <div className="text-sm font-semibold text-foreground">{group.name}</div>
                          <div className="text-[11px] text-muted-foreground">{group.req}</div>
                        </div>
                      </div>
                      {isGroupRecommended && (
                        <span className="rounded-full bg-[var(--status-ok-bg)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--status-ok-fg)]">
                          当前系统
                        </span>
                      )}
                    </div>

                    <div className="flex flex-1 flex-col gap-1.5 border-t border-border/70 pt-3">
                      {items.map((asset) => {
                        const row = shortRowTitle(asset.key);
                        const isPrimary = asset.key === primaryAsset?.key;
                        return (
                          <a
                            key={asset.key}
                            href={asset.downloadUrl}
                            className={`group flex items-center justify-between rounded-xl px-3 py-2.5 transition-colors ${
                              isPrimary ? "bg-muted/80 hover:bg-accent" : "hover:bg-muted/70"
                            }`}
                          >
                            <div className="min-w-0">
                              <div className="text-[13px] font-medium text-foreground">
                                {row.title}
                              </div>
                              <div className="text-[11px] text-muted-foreground">{row.meta}</div>
                            </div>
                            <div className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
                              {asset.sizeBytes > 0 && (
                                <span className="font-mono text-[11px] tabular-nums">
                                  {formatAssetSize(asset.sizeBytes)}
                                </span>
                              )}
                              <ArrowDownToLine className="size-3.5 text-foreground/60 transition-transform group-hover:translate-y-0.5 group-hover:text-primary" />
                            </div>
                          </a>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>

            {/* 底部轻量辅助行：校验文件 + 历史版本 + macOS 折叠提示 */}
            <div className="mt-5 flex flex-wrap items-center justify-between gap-3 px-1 text-xs text-muted-foreground">
              <details className="group">
                <summary className="inline-flex cursor-pointer list-none items-center gap-1 transition-colors hover:text-foreground">
                  <ChevronDown className="size-3.5 transition-transform group-open:rotate-180" />
                  <span>macOS 首次打开提示无法验证？</span>
                </summary>
                <div className="mt-2 flex flex-wrap items-center gap-2 rounded-lg border border-border bg-card px-3 py-2 text-[11.5px]">
                  <span>
                    打开「系统设置 → 隐私与安全性」底部点「仍要打开」，或拖入应用程序后执行：
                  </span>
                  <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-foreground">
                    {MAC_XATTR_CMD}
                  </code>
                  <button
                    type="button"
                    onClick={() => void handleCopyXattr()}
                    className="inline-flex cursor-pointer items-center gap-1 rounded border border-border px-1.5 py-0.5 text-[11px] text-foreground hover:bg-muted"
                  >
                    {copiedCmd ? (
                      <>
                        <Check className="size-3 text-[var(--status-ok-fg)]" />
                        <span>已复制</span>
                      </>
                    ) : (
                      <>
                        <Copy className="size-3" />
                        <span>复制</span>
                      </>
                    )}
                  </button>
                </div>
              </details>

              <div className="flex items-center gap-4">
                {release.checksumUrl && (
                  <a
                    href={release.checksumUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="font-mono transition-colors hover:text-foreground"
                  >
                    SHA256
                  </a>
                )}
                <a
                  href={releasesUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="transition-colors hover:text-foreground"
                >
                  全部版本
                </a>
              </div>
            </div>
          </section>
        )}
      </main>

      <footer className="mx-auto flex w-full max-w-4xl items-center justify-between border-t border-border/70 px-6 py-6 text-xs text-muted-foreground">
        <span>© 2026 Lumi · MIT License</span>
        <div className="flex items-center gap-4">
          <a href={WEB_APP_URL} className="transition-colors hover:text-foreground">
            solomcn.com
          </a>
          <a
            href={repoUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="transition-colors hover:text-foreground"
          >
            GitHub
          </a>
        </div>
      </footer>
    </div>
  );
}
