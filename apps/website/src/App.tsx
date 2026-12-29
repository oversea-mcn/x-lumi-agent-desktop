import {
  Cpu,
  Download,
  ExternalLink,
  FolderOpen,
  Laptop,
  Loader2,
  Monitor,
  RefreshCw,
  ShieldCheck,
  Terminal,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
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

function osIcon(os: DesktopReleaseAsset["os"]) {
  if (os === "macos") return Laptop;
  if (os === "windows") return Monitor;
  return Terminal;
}

function formatPublishedDate(iso: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString("zh-CN", { year: "numeric", month: "short", day: "numeric" });
}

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

  const publishedDate = formatPublishedDate(release?.publishedAt ?? null);

  return (
    <div className="min-h-screen bg-background text-foreground">
      {/* 顶栏 */}
      <header className="sticky top-0 z-20 border-b border-border/80 bg-background/90 backdrop-blur-sm">
        <div className="mx-auto flex h-14 max-w-5xl items-center justify-between px-6">
          <a href="/" className="flex items-center gap-2.5 text-left">
            <img
              src="/lumi-logo.png"
              alt="Lumi"
              className="size-7 rounded-lg object-cover shadow-xs"
            />
            <span className="text-[15px] font-semibold tracking-tight text-foreground">Lumi</span>
            <span className="rounded-md bg-muted px-1.5 py-0.5 text-[10.5px] font-medium text-muted-foreground">
              Desktop
            </span>
          </a>

          <div className="flex items-center gap-2">
            <a
              href={repoUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-card px-3 text-xs font-medium text-foreground transition-colors hover:bg-accent"
            >
              <span>GitHub</span>
              <ExternalLink className="size-3.5 text-muted-foreground" />
            </a>
            <a
              href={WEB_APP_URL}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3.5 text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90"
            >
              <span>进入网页版</span>
            </a>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-5xl space-y-10 px-6 py-12">
        {/* Hero */}
        <section className="soft-card border border-border/80 px-7 py-9 sm:px-10 sm:py-11">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center rounded-md bg-[var(--status-lumi-bg)] px-2 py-0.5 text-[11px] font-medium text-[var(--status-lumi-fg)]">
              开源桌面客户端
            </span>
            {release && (
              <span className="font-mono text-xs text-muted-foreground tabular-nums">
                {release.tag}
                {publishedDate ? ` · ${publishedDate}` : ""}
              </span>
            )}
          </div>

          <h1 className="mt-4 text-3xl font-semibold tracking-tight text-foreground sm:text-4xl">
            Lumi 桌面端
          </h1>
          <p className="mt-3 max-w-2xl text-sm leading-relaxed text-muted-foreground sm:text-[15px]">
            用本机算力处理大体积视频素材与 Agent 产物，品牌空间、账号与知识库与{" "}
            <a
              href={WEB_APP_URL}
              className="font-medium text-foreground underline-offset-4 hover:underline"
            >
              solomcn.com
            </a>{" "}
            实时同步。
          </p>

          <div className="mt-7 flex flex-wrap items-center gap-3">
            {loading ? (
              <button
                type="button"
                disabled
                className="inline-flex h-10 items-center gap-2 rounded-lg bg-primary/70 px-5 text-sm font-medium text-primary-foreground"
              >
                <Loader2 className="size-4 animate-spin" />
                <span>读取最新版本…</span>
              </button>
            ) : primaryAsset ? (
              <>
                <a
                  href={primaryAsset.downloadUrl}
                  className="inline-flex h-10 items-center gap-2 rounded-lg bg-primary px-5 text-sm font-medium text-primary-foreground shadow-xs transition-opacity hover:opacity-90"
                >
                  <Download className="size-4" />
                  <span>下载 {primaryAsset.label}</span>
                  {primaryAsset.sizeBytes > 0 && (
                    <span className="font-mono text-xs opacity-80 tabular-nums">
                      ({formatAssetSize(primaryAsset.sizeBytes)})
                    </span>
                  )}
                </a>
                <a
                  href={release?.releasePageUrl ?? releasesUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-border bg-card px-4 text-sm font-medium text-foreground transition-colors hover:bg-accent"
                >
                  <span>GitHub Releases</span>
                  <ExternalLink className="size-3.5 text-muted-foreground" />
                </a>
              </>
            ) : (
              <>
                <a
                  href={releasesUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex h-10 items-center gap-2 rounded-lg bg-primary px-5 text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90"
                >
                  <ExternalLink className="size-4" />
                  <span>前往 GitHub Releases</span>
                </a>
                <button
                  type="button"
                  onClick={() => void loadRelease()}
                  className="inline-flex h-10 cursor-pointer items-center gap-1.5 rounded-lg border border-border bg-card px-4 text-sm font-medium text-foreground transition-colors hover:bg-accent"
                >
                  <RefreshCw className="size-3.5" />
                  <span>重新检测</span>
                </button>
              </>
            )}
          </div>

          {!loading && result?.status === "empty" && (
            <p className="mt-3 text-xs text-muted-foreground">
              当前仓库尚未发布首个正式版本，发布首个 GitHub Release 后此页会自动展示全部平台安装包。
            </p>
          )}
          {!loading && result?.status === "error" && (
            <p className="mt-3 text-xs text-[var(--status-warn-fg)]">
              {result.message}，可直接点击上方按钮前往 GitHub Releases 下载。
            </p>
          )}
        </section>

        {/* 全平台下载列表 */}
        {release && release.assets.length > 0 && (
          <section className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-base font-semibold text-foreground">全部平台安装包</h2>
              {release.checksumUrl && (
                <a
                  href={release.checksumUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-mono text-xs text-muted-foreground hover:text-foreground hover:underline"
                >
                  <span>SHA256SUMS.txt</span>
                  <ExternalLink className="size-3" />
                </a>
              )}
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {release.assets.map((asset) => {
                const Icon = osIcon(asset.os);
                const recommended = asset.key === primaryAsset?.key;
                return (
                  <a
                    key={asset.key}
                    href={asset.downloadUrl}
                    className={`soft-card group flex flex-col justify-between gap-4 border p-4 transition-colors ${
                      recommended
                        ? "border-primary/45 ring-1 ring-primary/15"
                        : "border-border/80 hover:border-foreground/25"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2.5">
                        <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-muted text-foreground">
                          <Icon className="size-4" />
                        </span>
                        <div>
                          <div className="text-sm font-semibold text-foreground">{asset.label}</div>
                          <div className="text-xs text-muted-foreground">{asset.sublabel}</div>
                        </div>
                      </div>
                      {recommended && (
                        <span className="shrink-0 rounded-md bg-[var(--status-ok-bg)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--status-ok-fg)]">
                          推荐
                        </span>
                      )}
                    </div>

                    <div className="flex items-center justify-between gap-2 border-t border-border/60 pt-3 text-xs">
                      <span className="truncate font-mono text-[11px] text-muted-foreground tabular-nums">
                        {asset.sizeBytes > 0 ? formatAssetSize(asset.sizeBytes) : asset.filename}
                      </span>
                      <span className="inline-flex shrink-0 items-center gap-1 font-medium text-primary group-hover:underline">
                        <Download className="size-3.5" />
                        下载
                      </span>
                    </div>
                  </a>
                );
              })}
            </div>

            <p className="text-xs text-muted-foreground">
              macOS 首次打开若提示「无法验证开发者」，可在访达中右键应用选择「打开」，或在终端执行{" "}
              <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-foreground">
                xattr -cr &quot;/Applications/Lumi Desktop.app&quot;
              </code>
              。
            </p>
          </section>
        )}

        {/* 三大特点 */}
        <section className="grid grid-cols-1 gap-3.5 sm:grid-cols-3">
          {[
            {
              icon: FolderOpen,
              title: "本地素材零上传",
              desc: "直接扫描并剪辑本地硬盘的视频与图片原片，产物留在本机，只在签字发布时外发。",
            },
            {
              icon: Cpu,
              title: "多运行时原生挂载",
              desc: "开箱即用内置运行时，同时支持挂载本机 Claude Code、Codex、Antigravity 与 Windows / WSL。",
            },
            {
              icon: ShieldCheck,
              title: "人工签核与自动更新",
              desc: "所有外发经人工签核、绝不自动重发；凭据存系统钥匙串，客户端支持后台自动更新。",
            },
          ].map((item) => {
            const Icon = item.icon;
            return (
              <div key={item.title} className="soft-card border border-border/80 p-5">
                <span className="grid size-8 place-items-center rounded-lg bg-muted text-harbor">
                  <Icon className="size-4" />
                </span>
                <h3 className="mt-3 text-sm font-semibold text-foreground">{item.title}</h3>
                <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">{item.desc}</p>
              </div>
            );
          })}
        </section>

        {/* 更新说明 */}
        {release?.notes && (
          <section className="soft-card border border-border/80 p-6">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-foreground">更新说明（{release.tag}）</h2>
              <a
                href={release.releasePageUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="text-xs text-muted-foreground hover:text-foreground hover:underline"
              >
                在 GitHub 查看完整记录
              </a>
            </div>
            <pre className="mt-3 max-h-72 overflow-y-auto whitespace-pre-wrap font-sans text-xs leading-relaxed text-muted-foreground">
              {release.notes}
            </pre>
          </section>
        )}
      </main>

      <footer className="border-t border-border/70 py-6">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-3 px-6 text-xs text-muted-foreground">
          <span>Lumi Desktop · MIT License</span>
          <div className="flex items-center gap-4">
            <a href={WEB_APP_URL} className="hover:text-foreground hover:underline">
              solomcn.com
            </a>
            <a
              href={releasesUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="hover:text-foreground hover:underline"
            >
              Releases
            </a>
            <a
              href={repoUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="hover:text-foreground hover:underline"
            >
              GitHub
            </a>
          </div>
        </div>
      </footer>
    </div>
  );
}
