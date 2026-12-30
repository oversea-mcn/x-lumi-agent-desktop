import type { LocalMediaItem, WorkspaceDto } from "@lumi-desktop/shared";
import {
  CornerUpLeft,
  Download,
  ExternalLink,
  FileText,
  Film,
  FolderOpen,
  Image as ImageIcon,
  Loader2,
  Music,
  PanelRight,
  Play,
  RefreshCw,
} from "lucide-react";
import { memo, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import {
  getDaemonBaseUrlSnapshot,
  resolveDaemonBaseUrl,
  subscribeDaemonBaseUrl,
} from "../lib/daemon.ts";

const INSPECTOR_WIDTH_KEY = "lumi.inspector.width.v1";
const INSPECTOR_MIN_W = 240;
const INSPECTOR_MAX_W = 480;
const INSPECTOR_DEFAULT_W = 320;

export type InspectorTab = "media" | "approvals";

interface InspectorPaneProps {
  workspace: WorkspaceDto | null;
  mediaItems: LocalMediaItem[];
  onChangeLocalDir: () => void;
  onRefreshMedia: () => void;
  onPickMediaIntoPrompt: (item: LocalMediaItem) => void;
  onToggleCollapse?: () => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function kindLabel(kind: LocalMediaItem["kind"]): string {
  switch (kind) {
    case "video":
      return "视频";
    case "image":
      return "图片";
    case "audio":
      return "音频";
    case "document":
      return "文档";
    default:
      return "文件";
  }
}

function getFileExt(name: string): string {
  const idx = name.lastIndexOf(".");
  return idx >= 0 ? name.slice(idx).toLowerCase() : "";
}

const TEXT_PREVIEW_EXTS = new Set([
  ".md",
  ".markdown",
  ".txt",
  ".srt",
  ".vtt",
  ".json",
  ".csv",
  ".html",
  ".htm",
]);

/**
 * 1:1 还原 x-lumi-agent/apps/web/src/components/chat/conversation-artifacts-panel.tsx
 * 产物全存本地，点击弹窗直接本机流式预览，不提前上传 OSS。
 */
export const InspectorPane = memo(function InspectorPane({
  workspace,
  mediaItems,
  onChangeLocalDir,
  onRefreshMedia,
  onPickMediaIntoPrompt,
  onToggleCollapse,
}: InspectorPaneProps) {
  const daemonBase = useSyncExternalStore(subscribeDaemonBaseUrl, getDaemonBaseUrlSnapshot);
  const [previewItem, setPreviewItem] = useState<LocalMediaItem | null>(null);
  const [previewText, setPreviewText] = useState<string | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [htmlMode, setHtmlMode] = useState<"render" | "source">("render");
  const [failedThumbUrls, setFailedThumbUrls] = useState<Record<string, boolean>>({});
  const [paneWidth, setPaneWidth] = useState<number>(() => {
    const raw = Number(window.localStorage.getItem(INSPECTOR_WIDTH_KEY));
    if (Number.isFinite(raw) && raw >= INSPECTOR_MIN_W && raw <= INSPECTOR_MAX_W) return raw;
    return INSPECTOR_DEFAULT_W;
  });
  const resizingRef = useRef<{ startX: number; startW: number } | null>(null);

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      if (!resizingRef.current) return;
      const next = Math.min(
        INSPECTOR_MAX_W,
        Math.max(
          INSPECTOR_MIN_W,
          resizingRef.current.startW + (resizingRef.current.startX - e.clientX),
        ),
      );
      setPaneWidth(next);
    };
    const onUp = () => {
      if (!resizingRef.current) return;
      resizingRef.current = null;
      document.body.style.cursor = "";
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, []);

  useEffect(() => {
    window.localStorage.setItem(INSPECTOR_WIDTH_KEY, String(paneWidth));
  }, [paneWidth]);

  useEffect(() => {
    void resolveDaemonBaseUrl();
  }, []);

  const fileUrl = (item: LocalMediaItem) => {
    if (!workspace) return "";
    return `${daemonBase}/api/workspaces/${encodeURIComponent(workspace.id)}/media/file?path=${encodeURIComponent(item.path)}`;
  };

  useEffect(() => {
    if (!previewItem || !workspace) {
      setPreviewText(null);
      setPreviewLoading(false);
      return;
    }
    const ext = getFileExt(previewItem.name);
    if (!TEXT_PREVIEW_EXTS.has(ext)) {
      setPreviewText(null);
      setPreviewLoading(false);
      return;
    }
    let cancelled = false;
    setHtmlMode("render");
    setPreviewLoading(true);
    const url = `${daemonBase}/api/workspaces/${encodeURIComponent(workspace.id)}/media/file?path=${encodeURIComponent(previewItem.path)}`;
    void fetch(url)
      .then((res) => (res.ok ? res.text() : Promise.reject(new Error(`读取失败 (${res.status})`))))
      .then((txt) => {
        if (cancelled) return;
        const cap = ext === ".html" || ext === ".htm" ? 512_000 : 256_000;
        setPreviewText(
          txt.length > cap
            ? `${txt.slice(0, cap)}\n\n…（文件过大，仅展示前 ${Math.round(cap / 1024)}KB）`
            : txt,
        );
      })
      .catch((err) => {
        if (!cancelled) {
          setPreviewText(err instanceof Error ? err.message : "预览读取失败");
        }
      })
      .finally(() => {
        if (!cancelled) setPreviewLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [previewItem, workspace, daemonBase]);

  const shortcutLabel = window.lumiDesktop?.platform === "darwin" ? "⌘L" : "Ctrl+L";

  return (
    <>
      <aside
        aria-label="本会话产物"
        style={{ width: paneWidth }}
        className="relative flex shrink-0 flex-col border-l border-border/70 bg-card/50"
      >
        <hr
          aria-orientation="vertical"
          aria-label="调整右侧栏宽度"
          title="拖动调整宽度，双击恢复默认"
          onPointerDown={(e) => {
            resizingRef.current = { startX: e.clientX, startW: paneWidth };
            document.body.style.cursor = "col-resize";
          }}
          onDoubleClick={() => setPaneWidth(INSPECTOR_DEFAULT_W)}
          className="absolute inset-y-0 -left-0.5 z-20 m-0 h-full w-1.5 cursor-col-resize border-0 bg-transparent transition-colors hover:bg-primary/25"
        />
        {/* 顶栏对齐截图：h-12 与主画布顶栏齐平，Windows 下给右上角窗口按钮留位不遮挡操作图标 */}
        <div
          className={`titlebar-drag flex h-12 shrink-0 items-center justify-between border-b border-border/60 px-3.5 ${
            window.lumiDesktop?.platform === "win32" ? "pr-[144px]" : ""
          }`}
        >
          <div className="titlebar-no-drag flex items-center gap-1.5 text-xs font-semibold text-foreground">
            <span>产物</span>
            {mediaItems.length > 0 && (
              <Badge variant="muted" className="px-1.5 py-0 text-[10px] tabular-nums">
                {mediaItems.length}
              </Badge>
            )}
          </div>
          <div className="titlebar-no-drag flex items-center gap-0.5">
            {workspace && (
              <button
                type="button"
                onClick={onChangeLocalDir}
                title={`更换本地文件夹（当前：${workspace.rootDir}）`}
                className="grid size-6 cursor-pointer place-items-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              >
                <FolderOpen className="size-3.5" />
              </button>
            )}
            <button
              type="button"
              onClick={onRefreshMedia}
              title="刷新本地产物"
              className="grid size-6 cursor-pointer place-items-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <RefreshCw className="size-3.5" />
            </button>
            {onToggleCollapse && (
              <button
                type="button"
                onClick={onToggleCollapse}
                title={`收起右侧边栏 (${shortcutLabel})`}
                aria-label="收起右侧边栏"
                className="grid size-6 cursor-pointer place-items-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              >
                <PanelRight className="size-3.5" />
              </button>
            )}
          </div>
        </div>

        <div className="flex-1 space-y-2 overflow-y-auto p-3.5">
          {mediaItems.length === 0 ? (
            <div className="py-10 text-center text-xs leading-relaxed text-muted-foreground">
              <p>本地目录的素材与 Agent 生成的视频、封面会显示在这里</p>
              {workspace && (
                <button
                  type="button"
                  onClick={onChangeLocalDir}
                  className="mt-3 cursor-pointer text-xs font-medium text-foreground underline-offset-4 hover:underline"
                >
                  选择本地素材文件夹
                </button>
              )}
            </div>
          ) : (
            mediaItems.map((item) => {
              const url = fileUrl(item);
              return (
                <div
                  key={item.path}
                  className="group flex items-center gap-2.5 rounded-xl bg-card p-2.5 shadow-xs ring-1 ring-border/55 transition-colors hover:ring-foreground/20"
                >
                  <button
                    type="button"
                    onClick={() => setPreviewItem(item)}
                    className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-left"
                    title={`预览 ${item.name}`}
                  >
                    {item.kind === "image" ? (
                      <span className="relative grid size-10 shrink-0 place-items-center overflow-hidden rounded-lg bg-muted/70 text-muted-foreground">
                        {failedThumbUrls[url] || !url ? (
                          <ImageIcon className="size-4 opacity-60" />
                        ) : (
                          <img
                            src={url}
                            alt={item.name}
                            loading="lazy"
                            decoding="async"
                            onError={() => setFailedThumbUrls((prev) => ({ ...prev, [url]: true }))}
                            className="size-full object-cover"
                          />
                        )}
                      </span>
                    ) : item.kind === "video" ? (
                      <span className="relative grid size-10 shrink-0 place-items-center overflow-hidden rounded-lg bg-foreground/90 text-background">
                        <Film className="size-4 opacity-85" />
                        <span className="absolute right-0.5 bottom-0.5 grid size-4 place-items-center rounded-full bg-background/90 text-foreground shadow-xs">
                          <Play className="ml-0.5 size-2.5 fill-current" />
                        </span>
                      </span>
                    ) : (
                      <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground">
                        {item.kind === "audio" ? (
                          <Music className="size-4" />
                        ) : (
                          <FileText className="size-4" />
                        )}
                      </span>
                    )}

                    <div className="min-w-0 flex-1">
                      <div className="truncate text-xs font-medium text-foreground">
                        {item.name}
                      </div>
                      <div className="mt-0.5 truncate text-[11px] text-muted-foreground tabular-nums">
                        {kindLabel(item.kind)} · {formatBytes(item.sizeBytes)}
                      </div>
                    </div>
                  </button>

                  <div className="flex shrink-0 items-center gap-0.5 opacity-60 transition-opacity group-hover:opacity-100">
                    <button
                      type="button"
                      onClick={() => onPickMediaIntoPrompt(item)}
                      title="引用到对话"
                      className="grid size-7 cursor-pointer place-items-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                    >
                      <CornerUpLeft className="size-3.5" />
                    </button>
                    {window.lumiDesktop?.revealInFolder && (
                      <button
                        type="button"
                        onClick={() => void window.lumiDesktop?.revealInFolder(item.path)}
                        title="在文件夹中显示"
                        className="grid size-7 cursor-pointer place-items-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                      >
                        <ExternalLink className="size-3.5" />
                      </button>
                    )}
                    <a
                      href={url}
                      download={item.name}
                      title="另存为"
                      className="grid size-7 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                    >
                      <Download className="size-3.5" />
                    </a>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </aside>

      <Dialog open={previewItem !== null} onOpenChange={(o) => !o && setPreviewItem(null)}>
        <DialogContent className="sm:max-w-4xl p-3">
          {previewItem &&
            (() => {
              const ext = getFileExt(previewItem.name);
              const isHtml = ext === ".html" || ext === ".htm";
              const isPdf = ext === ".pdf";
              const isText = TEXT_PREVIEW_EXTS.has(ext);
              return (
                <>
                  <div className="flex items-center justify-between gap-2 pr-8">
                    <DialogTitle className="truncate text-sm font-medium">
                      {previewItem.name}
                    </DialogTitle>
                    <div className="flex shrink-0 items-center gap-2">
                      {isHtml && (
                        <div className="inline-flex rounded-md bg-muted p-0.5 text-[11px]">
                          <button
                            type="button"
                            onClick={() => setHtmlMode("render")}
                            className={`cursor-pointer rounded px-2 py-0.5 ${
                              htmlMode === "render"
                                ? "bg-card font-medium text-foreground shadow-2xs"
                                : "text-muted-foreground"
                            }`}
                          >
                            预览
                          </button>
                          <button
                            type="button"
                            onClick={() => setHtmlMode("source")}
                            className={`cursor-pointer rounded px-2 py-0.5 ${
                              htmlMode === "source"
                                ? "bg-card font-medium text-foreground shadow-2xs"
                                : "text-muted-foreground"
                            }`}
                          >
                            源码
                          </button>
                        </div>
                      )}
                      {window.lumiDesktop?.revealInFolder && (
                        <button
                          type="button"
                          onClick={() => void window.lumiDesktop?.revealInFolder(previewItem.path)}
                          className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-border px-2 py-0.5 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground"
                        >
                          <ExternalLink className="size-3" />
                          <span>打开目录</span>
                        </button>
                      )}
                      <span className="font-mono text-xs text-muted-foreground">
                        {kindLabel(previewItem.kind)} · {formatBytes(previewItem.sizeBytes)}
                      </span>
                    </div>
                  </div>
                  <div className="flex max-h-[78vh] items-center justify-center overflow-hidden rounded-xl bg-muted/40">
                    {previewItem.kind === "video" ? (
                      <video
                        src={fileUrl(previewItem)}
                        controls
                        autoPlay
                        className="max-h-[74vh] w-full rounded-lg bg-black"
                      >
                        <track kind="captions" />
                      </video>
                    ) : previewItem.kind === "image" ? (
                      <img
                        src={fileUrl(previewItem)}
                        alt={previewItem.name}
                        className="max-h-[74vh] w-auto object-contain"
                      />
                    ) : previewItem.kind === "audio" ? (
                      <audio src={fileUrl(previewItem)} controls className="w-full p-6">
                        <track kind="captions" />
                      </audio>
                    ) : isPdf ? (
                      <iframe
                        src={fileUrl(previewItem)}
                        title={previewItem.name}
                        className="h-[74vh] w-full rounded-lg bg-white"
                      />
                    ) : isHtml ? (
                      previewLoading ? (
                        <div className="flex items-center gap-2 p-10 text-xs text-muted-foreground">
                          <Loader2 className="size-4 animate-spin" />
                          <span>加载中…</span>
                        </div>
                      ) : htmlMode === "render" ? (
                        <iframe
                          sandbox="allow-scripts"
                          srcDoc={previewText ?? ""}
                          title={previewItem.name}
                          className="h-[74vh] w-full rounded-lg bg-white"
                        />
                      ) : (
                        <pre className="max-h-[74vh] w-full overflow-auto whitespace-pre-wrap break-words p-4 font-mono text-xs leading-relaxed text-foreground">
                          {previewText ?? ""}
                        </pre>
                      )
                    ) : isText ? (
                      previewLoading ? (
                        <div className="flex items-center gap-2 p-10 text-xs text-muted-foreground">
                          <Loader2 className="size-4 animate-spin" />
                          <span>加载中…</span>
                        </div>
                      ) : (
                        <pre className="max-h-[74vh] w-full overflow-auto whitespace-pre-wrap break-words p-4 font-mono text-xs leading-relaxed text-foreground">
                          {previewText ?? ""}
                        </pre>
                      )
                    ) : (
                      <div className="p-8 text-xs text-muted-foreground">
                        本地路径：{previewItem.path}
                      </div>
                    )}
                  </div>
                </>
              );
            })()}
        </DialogContent>
      </Dialog>
    </>
  );
});
