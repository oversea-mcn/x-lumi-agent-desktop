import type { LocalMediaItem, WorkspaceDto } from "@lumi-desktop/shared";
import {
  CornerUpLeft,
  Download,
  FileText,
  Film,
  FolderOpen,
  Image as ImageIcon,
  Music,
  Play,
  RefreshCw,
} from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import {
  getDaemonBaseUrlSnapshot,
  resolveDaemonBaseUrl,
  subscribeDaemonBaseUrl,
} from "../lib/daemon.ts";

export type InspectorTab = "media" | "approvals";

interface InspectorPaneProps {
  workspace: WorkspaceDto | null;
  mediaItems: LocalMediaItem[];
  onChangeLocalDir: () => void;
  onRefreshMedia: () => void;
  onPickMediaIntoPrompt: (item: LocalMediaItem) => void;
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
    default:
      return "文件";
  }
}

/**
 * 1:1 还原 x-lumi-agent/apps/web/src/components/chat/conversation-artifacts-panel.tsx
 * 产物全存本地，点击弹窗直接本机流式预览，不提前上传 OSS。
 */
export function InspectorPane({
  workspace,
  mediaItems,
  onChangeLocalDir,
  onRefreshMedia,
  onPickMediaIntoPrompt,
}: InspectorPaneProps) {
  const daemonBase = useSyncExternalStore(subscribeDaemonBaseUrl, getDaemonBaseUrlSnapshot);
  const [previewItem, setPreviewItem] = useState<LocalMediaItem | null>(null);
  const [failedThumbUrls, setFailedThumbUrls] = useState<Record<string, boolean>>({});

  useEffect(() => {
    void resolveDaemonBaseUrl();
  }, []);

  const fileUrl = (item: LocalMediaItem) => {
    if (!workspace) return "";
    return `${daemonBase}/api/workspaces/${encodeURIComponent(workspace.id)}/media/file?path=${encodeURIComponent(item.path)}`;
  };

  return (
    <>
      <aside
        aria-label="本会话产物"
        className="flex w-80 shrink-0 flex-col border-l border-border/70 bg-card/50"
      >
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
          {previewItem && (
            <>
              <div className="flex items-center justify-between gap-2 pr-8">
                <DialogTitle className="truncate text-sm font-medium">
                  {previewItem.name}
                </DialogTitle>
                <span className="font-mono text-xs text-muted-foreground">
                  {kindLabel(previewItem.kind)} · {formatBytes(previewItem.sizeBytes)}
                </span>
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
                ) : (
                  <div className="p-8 text-xs text-muted-foreground">
                    本地路径：{previewItem.path}
                  </div>
                )}
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
