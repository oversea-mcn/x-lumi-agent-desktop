import {
  AlertCircle,
  FileArchive,
  FileText,
  Film,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { AssetInfo, AssetKind, Caller } from "@/lib/api";
import {
  CHAT_UPLOAD_ACCEPT,
  classifyFileKind,
  isUploadAborted,
  OSS_PARALLEL,
  uploadWorkspaceFile,
} from "@/lib/uploads";
import { cn } from "@/lib/utils";

export interface DraftAttachment {
  localId: string;
  file?: File;
  name: string;
  kind: AssetKind;
  previewUrl?: string;
  status: "uploading" | "ready" | "error";
  progress: number;
  asset?: AssetInfo;
  error?: string;
}

/**
 * 对话输入框通用的附件上传 Hook(参考 lumi-prototype attachment.aui + lumi-mvp chat-uploads):
 * - 3 路并发直传 OSS,跨批次共享防重名集合;
 * - 每条上传挂独立 AbortController,移除/切工作区/卸载即中止 XHR 并清理 objectURL;
 * - 支持失败单条点击重试(防连点重复上传)与预置已有素材。
 */
export function useDraftAttachments(opts: {
  caller: Caller;
  workspaceId: string | null;
  /** 是否允许上传压缩包(归类为 file,仅对话/首页输入框开启,社媒发布弹窗保持 false)。 */
  allowArchives?: boolean;
  onError?: (msg: string) => void;
}) {
  const { caller, workspaceId, allowArchives = false, onError } = opts;
  const [items, setItems] = useState<DraftAttachment[]>([]);
  const itemsRef = useRef<DraftAttachment[]>(items);
  itemsRef.current = items;

  const urlsRef = useRef<Set<string>>(new Set());
  const controllersRef = useRef<Map<string, AbortController>>(new Map());
  const cancelledIdsRef = useRef<Set<string>>(new Set());
  const takenNamesRef = useRef<Set<string>>(new Set());
  const seqRef = useRef(0);
  const genRef = useRef(0);
  const prevWsIdRef = useRef<string | null>(workspaceId);

  const abortAllAndRevoke = useCallback(() => {
    genRef.current += 1;
    for (const ctrl of controllersRef.current.values()) ctrl.abort();
    controllersRef.current.clear();
    cancelledIdsRef.current.clear();
    takenNamesRef.current.clear();
    for (const u of urlsRef.current) URL.revokeObjectURL(u);
    urlsRef.current.clear();
  }, []);

  // 切换工作区时中止未完成上传并清空草稿,避免跨工作区错挂素材
  useEffect(() => {
    if (prevWsIdRef.current !== null && prevWsIdRef.current !== workspaceId) {
      abortAllAndRevoke();
      setItems([]);
    }
    prevWsIdRef.current = workspaceId;
  }, [workspaceId, abortAllAndRevoke]);

  // 组件卸载时中止所有上传并释放所有 objectURL
  useEffect(() => abortAllAndRevoke, [abortAllAndRevoke]);

  const runUpload = useCallback(
    async (localId: string, file: File, gen: number) => {
      if (!workspaceId || genRef.current !== gen || cancelledIdsRef.current.has(localId)) return;
      const ctrl = new AbortController();
      controllersRef.current.set(localId, ctrl);
      try {
        const asset = await uploadWorkspaceFile({
          caller,
          workspaceId,
          file,
          allowArchives,
          takenNames: takenNamesRef.current,
          signal: ctrl.signal,
          onProgress: (pct) => {
            if (genRef.current !== gen || ctrl.signal.aborted) return;
            setItems((prev) =>
              prev.map((it) => (it.localId === localId ? { ...it, progress: pct } : it)),
            );
          },
        });
        if (genRef.current !== gen || ctrl.signal.aborted) return;
        setItems((prev) =>
          prev.map((it) =>
            it.localId === localId
              ? { ...it, status: "ready", progress: 100, name: asset.name, asset, error: undefined }
              : it,
          ),
        );
      } catch (err) {
        if (genRef.current !== gen || ctrl.signal.aborted || isUploadAborted(err)) return;
        const msg = err instanceof Error ? err.message : "上传失败";
        setItems((prev) =>
          prev.map((it) => (it.localId === localId ? { ...it, status: "error", error: msg } : it)),
        );
        onError?.(`${file.name}：${msg}`);
      } finally {
        if (controllersRef.current.get(localId) === ctrl) {
          controllersRef.current.delete(localId);
        }
      }
    },
    [caller, workspaceId, allowArchives, onError],
  );

  const addFiles = useCallback(
    async (files: File[]) => {
      if (!workspaceId) {
        onError?.("先选一个工作区再上传文件");
        return;
      }
      const queued: Array<{ localId: string; file: File }> = [];
      const newDrafts: DraftAttachment[] = [];

      for (const file of files) {
        const kind = classifyFileKind(file, { allowArchives });
        if (!kind) {
          onError?.(
            allowArchives
              ? `暂不支持「${file.name}」，请传图片、视频、文档或压缩包`
              : `暂不支持「${file.name}」，请传图片、视频或文档`,
          );
          continue;
        }
        const localId = `att_${++seqRef.current}_${Date.now()}`;
        let previewUrl: string | undefined;
        if ((kind === "image" || kind === "video") && typeof URL !== "undefined") {
          previewUrl = URL.createObjectURL(file);
          urlsRef.current.add(previewUrl);
        }
        newDrafts.push({
          localId,
          file,
          name: file.name || "文件",
          kind,
          previewUrl,
          status: "uploading",
          progress: 0,
        });
        queued.push({ localId, file });
      }
      if (!newDrafts.length) return;
      setItems((prev) => [...prev, ...newDrafts]);

      const gen = genRef.current;
      let cursor = 0;
      const worker = async () => {
        while (cursor < queued.length && genRef.current === gen) {
          const entry = queued[cursor++];
          if (!entry) break;
          await runUpload(entry.localId, entry.file, gen);
        }
      };
      await Promise.all(Array.from({ length: Math.min(OSS_PARALLEL, queued.length) }, worker));
    },
    [workspaceId, allowArchives, onError, runUpload],
  );

  const addExistingAsset = useCallback((asset: AssetInfo) => {
    setItems((prev) => {
      if (prev.some((it) => it.asset?.id === asset.id)) return prev;
      return [
        ...prev,
        {
          localId: `existing_${asset.id}`,
          name: asset.name,
          kind: asset.kind,
          previewUrl: asset.kind === "image" || asset.kind === "video" ? asset.url : undefined,
          status: "ready",
          progress: 100,
          asset,
        },
      ];
    });
  }, []);

  const retryItem = useCallback(
    (localId: string) => {
      const target = itemsRef.current.find((i) => i.localId === localId);
      if (!target?.file || target.status !== "error") return;
      setItems((prev) =>
        prev.map((it) =>
          it.localId === localId
            ? { ...it, status: "uploading", progress: 0, error: undefined }
            : it,
        ),
      );
      void runUpload(localId, target.file, genRef.current);
    },
    [runUpload],
  );

  const removeItem = useCallback((localId: string) => {
    cancelledIdsRef.current.add(localId);
    const ctrl = controllersRef.current.get(localId);
    if (ctrl) {
      ctrl.abort();
      controllersRef.current.delete(localId);
    }
    const hit = itemsRef.current.find((i) => i.localId === localId);
    if (hit?.previewUrl && urlsRef.current.has(hit.previewUrl)) {
      URL.revokeObjectURL(hit.previewUrl);
      urlsRef.current.delete(hit.previewUrl);
    }
    setItems((prev) => prev.filter((i) => i.localId !== localId));
  }, []);

  const clear = useCallback(() => {
    abortAllAndRevoke();
    setItems([]);
  }, [abortAllAndRevoke]);

  const readyAssets = items
    .filter(
      (i): i is DraftAttachment & { asset: AssetInfo } => i.status === "ready" && Boolean(i.asset),
    )
    .map((i) => i.asset);
  const uploadingCount = items.filter((i) => i.status === "uploading").length;
  const failedCount = items.filter((i) => i.status === "error").length;

  return {
    items,
    readyAssets,
    uploadingCount,
    failedCount,
    addFiles,
    addExistingAsset,
    retryItem,
    removeItem,
    clear,
  };
}

/** 输入框上方紧凑附件条(对齐 lumi-prototype attachment.aui.tsx 视觉语言)。 */
export function DraftAttachmentStrip({
  items,
  onRemove,
  onRetry,
}: {
  items: readonly DraftAttachment[];
  onRemove: (localId: string) => void;
  onRetry: (localId: string) => void;
}) {
  const [preview, setPreview] = useState<{
    src: string;
    name: string;
    kind: "image" | "video";
  } | null>(null);
  if (items.length === 0) return null;

  return (
    <>
      <div className="flex w-full flex-wrap items-center gap-2 px-1 pb-2">
        {items.map((item) => {
          const mediaSrc =
            item.previewUrl ??
            (item.kind === "image" || item.kind === "video" ? item.asset?.url : undefined);
          const isImage = item.kind === "image" && Boolean(mediaSrc);
          const isVideo = item.kind === "video" && Boolean(mediaSrc);
          const canPreview = isImage || isVideo;
          const isUploading = item.status === "uploading";
          const isError = item.status === "error";

          return (
            <Tooltip key={item.localId}>
              <TooltipTrigger asChild>
                <div className="relative">
                  <button
                    type="button"
                    onClick={() => {
                      if (isError) onRetry(item.localId);
                      else if (isImage && mediaSrc)
                        setPreview({ src: mediaSrc, name: item.name, kind: "image" });
                      else if (isVideo && mediaSrc)
                        setPreview({ src: mediaSrc, name: item.name, kind: "video" });
                    }}
                    className={cn(
                      "relative flex size-14 items-center justify-center overflow-hidden rounded-xl border bg-muted/60 transition-transform active:scale-[0.97]",
                      isError ? "border-destructive/70 cursor-pointer" : "border-border",
                      canPreview && !isError ? "cursor-zoom-in" : "cursor-default",
                    )}
                    aria-label={
                      isError
                        ? `${item.name} 上传失败，点击重试`
                        : isUploading
                          ? `${item.name} 上传中 ${item.progress}%`
                          : item.name
                    }
                  >
                    {isImage && mediaSrc ? (
                      <img src={mediaSrc} alt={item.name} className="size-full object-cover" />
                    ) : isVideo && mediaSrc ? (
                      <>
                        <video
                          src={`${mediaSrc}#t=0.1`}
                          preload="metadata"
                          muted
                          playsInline
                          className="size-full object-cover"
                        />
                        {!isUploading && !isError && (
                          <span className="pointer-events-none absolute inset-0 grid place-items-center bg-foreground/20">
                            <span className="grid size-6 place-items-center rounded-full bg-card/90 text-foreground shadow-xs">
                              <Play className="ml-0.5 size-3 fill-current" />
                            </span>
                          </span>
                        )}
                      </>
                    ) : item.kind === "video" ? (
                      <div className="flex flex-col items-center gap-0.5 px-1 text-muted-foreground">
                        <Film className="size-5" />
                        <span className="max-w-12 truncate text-[9px]">{item.name}</span>
                      </div>
                    ) : item.kind === "file" ? (
                      <div className="flex flex-col items-center gap-0.5 px-1 text-muted-foreground">
                        <FileArchive className="size-5" />
                        <span className="max-w-12 truncate text-[9px]">{item.name}</span>
                      </div>
                    ) : (
                      <div className="flex flex-col items-center gap-0.5 px-1 text-muted-foreground">
                        <FileText className="size-5" />
                        <span className="max-w-12 truncate text-[9px]">{item.name}</span>
                      </div>
                    )}

                    {isUploading && (
                      <div className="absolute inset-0 flex flex-col items-center justify-center gap-0.5 bg-background/75 backdrop-blur-[2px]">
                        <Loader2 className="size-3.5 animate-spin text-tide" />
                        <span className="font-mono text-[10px] font-medium text-foreground tabular-nums">
                          {item.progress}%
                        </span>
                      </div>
                    )}

                    {isError && (
                      <div className="absolute inset-0 flex flex-col items-center justify-center gap-0.5 bg-background/80 backdrop-blur-[2px]">
                        <AlertCircle className="size-3.5 text-destructive" />
                        <span className="inline-flex items-center gap-0.5 text-[9px] font-medium text-destructive">
                          <RefreshCw className="size-2.5" />
                          重试
                        </span>
                      </div>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => onRemove(item.localId)}
                    aria-label={`移除 ${item.name}`}
                    className="absolute -top-1.5 -right-1.5 grid size-4.5 place-items-center rounded-full bg-foreground/80 text-background shadow-xs transition-transform hover:bg-foreground active:scale-95 cursor-pointer"
                  >
                    <X className="size-2.5 stroke-[2.5]" />
                  </button>
                </div>
              </TooltipTrigger>
              <TooltipContent side="top" className="max-w-60">
                <p className="truncate font-medium">{item.name}</p>
                {item.error && <p className="text-destructive">{item.error}</p>}
              </TooltipContent>
            </Tooltip>
          );
        })}
      </div>

      <Dialog open={Boolean(preview)} onOpenChange={(open) => !open && setPreview(null)}>
        <DialogContent className="max-w-3xl p-3">
          <DialogTitle className="truncate pr-8 text-sm font-medium">{preview?.name}</DialogTitle>
          {preview && (
            <div className="flex max-h-[78vh] items-center justify-center overflow-hidden rounded-xl bg-muted/40">
              {preview.kind === "video" ? (
                <video
                  src={preview.src}
                  controls
                  playsInline
                  className="max-h-[76vh] w-full object-contain"
                >
                  <track kind="captions" />
                </video>
              ) : (
                <img
                  src={preview.src}
                  alt={preview.name}
                  className="max-h-[76vh] w-auto object-contain"
                />
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

/** 输入框左下角 `+` 添加附件按钮(对齐 lumi-prototype ComposerAddAttachment)。 */
export function AddAttachmentButton({
  disabled,
  onFilesSelected,
}: {
  disabled?: boolean;
  onFilesSelected: (files: File[]) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={inputRef}
        type="file"
        multiple
        accept={CHAT_UPLOAD_ACCEPT}
        className="hidden"
        onChange={(e) => {
          const list = e.target.files ? Array.from(e.target.files) : [];
          e.target.value = "";
          if (list.length) onFilesSelected(list);
        }}
      />
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            disabled={disabled}
            onClick={() => inputRef.current?.click()}
            aria-label="上传图片、视频、文档或压缩包"
            className="grid size-8 shrink-0 place-items-center rounded-xl text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40 cursor-pointer"
          >
            <Plus className="size-4" />
          </button>
        </TooltipTrigger>
        <TooltipContent side="top">上传图片、视频、文档或压缩包（支持拖拽与粘贴）</TooltipContent>
      </Tooltip>
    </>
  );
}
