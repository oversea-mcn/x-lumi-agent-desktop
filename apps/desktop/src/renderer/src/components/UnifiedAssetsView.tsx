import type { LocalMediaItem, WorkspaceDto } from "@lumi-desktop/shared";
import {
  FileText,
  Film,
  FolderOpen,
  Image as ImageIcon,
  LayoutGrid,
  List,
  Music,
  Play,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Upload,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { KnowledgePanel, type KnowledgePanelHandle } from "@/components/assets/knowledge-panel";
import { SkillsPanel, type SkillsPanelHandle } from "@/components/assets/skills-panel";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  getDaemonBaseUrlSnapshot,
  resolveDaemonBaseUrl,
  subscribeDaemonBaseUrl,
} from "../lib/daemon.ts";

function LazyGridVideo({ url }: { url: string }) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el || visible) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisible(true);
          io.disconnect();
        }
      },
      { rootMargin: "160px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [visible]);

  return (
    <div ref={ref} className="size-full">
      {visible ? (
        <video
          src={`${url}#t=0.1`}
          muted
          playsInline
          preload="metadata"
          className="size-full object-cover"
        >
          <track kind="captions" />
        </video>
      ) : (
        <div className="flex size-full items-center justify-center bg-foreground/85 text-background">
          <Film className="size-6 opacity-75" />
        </div>
      )}
    </div>
  );
}

interface UnifiedAssetsViewProps {
  cloudWorkspaceId: string | null;
  cloudWorkspaceName: string | null;
  canWriteKnowledge: boolean;
  localWorkspace: WorkspaceDto | null;
  localMediaItems: LocalMediaItem[];
  onChangeLocalDir: () => void;
  onRefreshLocalMedia: () => void;
  onSendToChat: (prompt: string) => void;
  onToast: (msg: string) => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function UnifiedAssetsView({
  cloudWorkspaceId,
  cloudWorkspaceName,
  canWriteKnowledge,
  localWorkspace,
  localMediaItems,
  onChangeLocalDir,
  onRefreshLocalMedia,
  onSendToChat,
  onToast,
}: UnifiedAssetsViewProps) {
  const [tab, setTab] = useState<"materials" | "knowledge" | "skills">("materials");
  const [kindFilter, setKindFilter] = useState<"all" | "video" | "image" | "audio" | "subtitle">(
    "all",
  );
  const [query, setQuery] = useState("");
  const [viewMode, setViewMode] = useState<"grid" | "list">("grid");
  const [previewItem, setPreviewItem] = useState<LocalMediaItem | null>(null);
  const daemonBase = useSyncExternalStore(subscribeDaemonBaseUrl, getDaemonBaseUrlSnapshot);

  const [kbCount, setKbCount] = useState<number | null>(null);
  const [kbUploading, setKbUploading] = useState(false);
  const [skillsCount, setSkillsCount] = useState<number | null>(null);
  const kbRef = useRef<KnowledgePanelHandle>(null);
  const skillsRef = useRef<SkillsPanelHandle>(null);

  useEffect(() => {
    void resolveDaemonBaseUrl();
  }, []);

  const filteredMedia = useMemo(() => {
    const q = query.trim().toLowerCase();
    return localMediaItems.filter((item) => {
      if (kindFilter !== "all" && item.kind !== kindFilter) return false;
      if (!q) return true;
      return item.name.toLowerCase().includes(q) || item.relativePath.toLowerCase().includes(q);
    });
  }, [localMediaItems, kindFilter, query]);

  const mediaUrl = (item: LocalMediaItem) => {
    if (!localWorkspace) return "";
    return `${daemonBase}/api/workspaces/${encodeURIComponent(localWorkspace.id)}/media/file?path=${encodeURIComponent(item.path)}`;
  };

  const isWinOverlay =
    typeof window !== "undefined" &&
    (window as { lumiDesktop?: { platform?: string } }).lumiDesktop?.platform === "win32";

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      {/* 顶栏 1:1 对齐 x-lumi-agent/apps/web/src/views/assets-view.tsx（Windows 留出右上角窗口按钮边距） */}
      <div className="shrink-0 border-b border-border/80 bg-background px-7 pt-5">
        <div className="mx-auto flex w-full max-w-[1280px] flex-col gap-3">
          <div
            className={`flex min-h-9 flex-wrap items-center justify-between gap-3 ${
              isWinOverlay ? "pr-[148px]" : ""
            }`}
          >
            <h1 className="text-[20px] font-semibold tracking-tight text-foreground">资产库</h1>

            {tab === "materials" ? (
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={onChangeLocalDir}
                  className="gap-1.5"
                >
                  <FolderOpen className="size-3.5" />
                  <span>更换本地目录</span>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={onRefreshLocalMedia}
                  className="gap-1.5"
                >
                  <RefreshCw className="size-3.5" />
                  <span>刷新</span>
                </Button>
              </div>
            ) : tab === "knowledge" && canWriteKnowledge ? (
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => kbRef.current?.openReorganize()}
                  className="gap-1.5"
                >
                  <Sparkles className="size-3.5" />
                  <span>重新整理品牌资料</span>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={kbUploading}
                  onClick={() => kbRef.current?.triggerUploadFile()}
                  className="gap-1.5"
                >
                  <Upload className="size-3.5" />
                  <span>{kbUploading ? "导入中…" : "导入文档"}</span>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  onClick={() => kbRef.current?.openCreate()}
                  className="gap-1.5"
                >
                  <Plus className="size-3.5" />
                  <span>新建文档</span>
                </Button>
              </div>
            ) : tab === "skills" ? (
              <Button
                type="button"
                size="sm"
                onClick={() => skillsRef.current?.openCreate()}
                className="gap-1.5"
              >
                <Plus className="size-3.5" />
                <span>新建技能</span>
              </Button>
            ) : null}
          </div>

          <div role="tablist" aria-label="资产库分组" className="-mb-px flex items-center gap-1">
            {(
              [
                { id: "materials", label: "本地素材", count: localMediaItems.length },
                { id: "knowledge", label: "品牌知识库", count: kbCount },
                { id: "skills", label: "技能", count: skillsCount },
              ] as const
            ).map((t) => {
              const active = tab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setTab(t.id)}
                  className={`relative flex cursor-pointer items-center gap-1.5 px-3.5 py-2.5 text-[13.5px] transition-colors ${
                    active
                      ? "font-medium text-foreground after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:bg-foreground"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  <span>{t.label}</span>
                  {t.count !== null && (
                    <span className="rounded-full bg-muted px-1.5 py-0.2 font-mono text-[11px] tabular-nums text-muted-foreground">
                      {t.count}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* 主体 */}
      <div className="min-h-0 flex-1 overflow-y-auto px-7 py-5 [scrollbar-gutter:stable]">
        <div className="mx-auto w-full max-w-[1280px]">
          {tab === "materials" ? (
            <div className="space-y-4">
              {/* 本机目录 + 筛选条 */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-1.5">
                  {(
                    [
                      ["all", "全部"],
                      ["video", "视频"],
                      ["image", "图片"],
                      ["audio", "音频"],
                      ["subtitle", "字幕"],
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setKindFilter(id)}
                      className={`cursor-pointer rounded-lg px-2.5 py-1 text-xs transition-colors ${
                        kindFilter === id
                          ? "bg-foreground font-medium text-background"
                          : "bg-muted/70 text-muted-foreground hover:bg-muted hover:text-foreground"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                  {localWorkspace && (
                    <span
                      title={localWorkspace.rootDir}
                      className="ml-2 max-w-[320px] truncate font-mono text-[11.5px] text-muted-foreground"
                    >
                      {localWorkspace.rootDir}
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  <div className="relative w-52">
                    <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
                    <Input
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      placeholder="搜索本地素材…"
                      className="h-8 pl-8 text-xs"
                    />
                  </div>
                  <div className="flex items-center rounded-lg border border-border bg-card p-0.5">
                    <button
                      type="button"
                      onClick={() => setViewMode("grid")}
                      className={`cursor-pointer rounded-md p-1.5 ${
                        viewMode === "grid"
                          ? "bg-muted text-foreground"
                          : "text-muted-foreground hover:text-foreground"
                      }`}
                      title="网格视图"
                    >
                      <LayoutGrid className="size-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setViewMode("list")}
                      className={`cursor-pointer rounded-md p-1.5 ${
                        viewMode === "list"
                          ? "bg-muted text-foreground"
                          : "text-muted-foreground hover:text-foreground"
                      }`}
                      title="列表视图"
                    >
                      <List className="size-3.5" />
                    </button>
                  </div>
                </div>
              </div>

              {filteredMedia.length === 0 ? (
                <div className="soft-card flex flex-col items-center justify-center border border-dashed border-border py-16 text-center">
                  <FolderOpen className="size-8 text-muted-foreground/60" />
                  <div className="mt-3 text-sm font-medium text-foreground">
                    当前本地目录暂无素材
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={onChangeLocalDir}
                    className="mt-4"
                  >
                    选择本地素材文件夹
                  </Button>
                </div>
              ) : viewMode === "grid" ? (
                <div className="grid grid-cols-2 gap-3.5 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
                  {filteredMedia.map((item) => {
                    const url = mediaUrl(item);
                    return (
                      <div
                        key={item.path}
                        className="soft-card group flex flex-col overflow-hidden border border-border/80 transition-colors hover:border-foreground/25"
                      >
                        <button
                          type="button"
                          onClick={() => setPreviewItem(item)}
                          className="relative aspect-video w-full cursor-pointer overflow-hidden bg-muted"
                        >
                          {item.kind === "image" ? (
                            <img
                              src={url}
                              alt={item.name}
                              loading="lazy"
                              decoding="async"
                              className="size-full object-cover transition-transform duration-200 group-hover:scale-105"
                            />
                          ) : item.kind === "video" ? (
                            <>
                              <LazyGridVideo url={url} />
                              <span className="absolute right-2 bottom-2 grid size-7 place-items-center rounded-full bg-foreground/80 text-background shadow-sm">
                                <Play className="ml-0.5 size-3.5 fill-current" />
                              </span>
                            </>
                          ) : (
                            <div className="flex size-full items-center justify-center text-muted-foreground">
                              {item.kind === "audio" ? (
                                <Music className="size-7" />
                              ) : (
                                <FileText className="size-7" />
                              )}
                            </div>
                          )}
                        </button>
                        <div className="flex flex-1 flex-col justify-between gap-2 p-2.5">
                          <div className="min-w-0">
                            <div
                              className="truncate text-xs font-medium text-foreground"
                              title={item.name}
                            >
                              {item.name}
                            </div>
                            <div className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground">
                              {formatBytes(item.sizeBytes)}
                            </div>
                          </div>
                          <div className="flex items-center justify-between gap-1">
                            <button
                              type="button"
                              onClick={() => onSendToChat(`请处理本地素材 ${item.relativePath}：`)}
                              className="cursor-pointer rounded-md bg-muted px-2 py-1 text-[11px] font-medium text-foreground transition-colors hover:bg-accent"
                            >
                              在对话中使用
                            </button>
                            <button
                              type="button"
                              onClick={() => setPreviewItem(item)}
                              className="cursor-pointer text-[11px] text-muted-foreground hover:text-foreground"
                            >
                              预览
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="soft-card divide-y divide-border/70 overflow-hidden border border-border/80">
                  {filteredMedia.map((item) => (
                    <div
                      key={item.path}
                      className="flex items-center justify-between gap-3 px-4 py-2.5 text-xs hover:bg-muted/40"
                    >
                      <button
                        type="button"
                        onClick={() => setPreviewItem(item)}
                        className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 text-left"
                      >
                        <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground">
                          {item.kind === "video" ? (
                            <Film className="size-4" />
                          ) : item.kind === "image" ? (
                            <ImageIcon className="size-4" />
                          ) : item.kind === "audio" ? (
                            <Music className="size-4" />
                          ) : (
                            <FileText className="size-4" />
                          )}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="truncate font-medium text-foreground">{item.name}</div>
                          <div className="truncate font-mono text-[11px] text-muted-foreground">
                            {item.relativePath}
                          </div>
                        </div>
                      </button>
                      <span className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">
                        {formatBytes(item.sizeBytes)}
                      </span>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => onSendToChat(`请处理本地素材 ${item.relativePath}：`)}
                      >
                        在对话中使用
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : tab === "knowledge" && cloudWorkspaceId ? (
            <KnowledgePanel
              ref={kbRef}
              identity={null}
              workspaceId={cloudWorkspaceId}
              workspaceName={cloudWorkspaceName}
              canWrite={canWriteKnowledge}
              onCountChange={setKbCount}
              onUploadingChange={setKbUploading}
              onToast={onToast}
            />
          ) : tab === "skills" && cloudWorkspaceId ? (
            <SkillsPanel
              ref={skillsRef}
              identity={null}
              workspaceId={cloudWorkspaceId}
              canWrite={canWriteKnowledge}
              onCountChange={setSkillsCount}
              onUsePrompt={onSendToChat}
              onToast={onToast}
            />
          ) : (
            <div className="py-16 text-center text-xs text-muted-foreground">请先选择品牌空间</div>
          )}
        </div>
      </div>

      {/* 本地素材预览弹窗 */}
      <Dialog open={previewItem !== null} onOpenChange={(o) => !o && setPreviewItem(null)}>
        <DialogContent className="sm:max-w-4xl p-3">
          {previewItem && (
            <>
              <div className="flex items-center justify-between gap-2 pr-8">
                <DialogTitle className="truncate text-sm font-medium">
                  {previewItem.name}
                </DialogTitle>
                <span className="font-mono text-xs text-muted-foreground">
                  {formatBytes(previewItem.sizeBytes)}
                </span>
              </div>
              <div className="flex max-h-[78vh] items-center justify-center overflow-hidden rounded-xl bg-muted/40">
                {previewItem.kind === "video" ? (
                  <video
                    src={mediaUrl(previewItem)}
                    controls
                    autoPlay
                    className="max-h-[74vh] w-full rounded-lg bg-black"
                  >
                    <track kind="captions" />
                  </video>
                ) : previewItem.kind === "image" ? (
                  <img
                    src={mediaUrl(previewItem)}
                    alt={previewItem.name}
                    className="max-h-[74vh] w-auto object-contain"
                  />
                ) : previewItem.kind === "audio" ? (
                  <audio src={mediaUrl(previewItem)} controls className="w-full p-6">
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
    </div>
  );
}
