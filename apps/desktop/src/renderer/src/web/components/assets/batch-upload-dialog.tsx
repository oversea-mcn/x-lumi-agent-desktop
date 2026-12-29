import { FileText, Film, Folder, FolderOpen, Image as ImageIcon, Upload, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import type { AssetKind, Caller } from "@/lib/api";
import { enqueueBackgroundUploads } from "@/lib/upload-manager";
import {
  appendDuplicateSuffix,
  classifyFileKind,
  deriveBatchAssetMeta,
  formatFileSize,
  UPLOAD_ACCEPT,
} from "@/lib/uploads";

interface PendingBatchItem {
  localId: string;
  file: File;
  name: string;
  kind: AssetKind;
  size: number;
}

export interface BatchUploadDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  caller: Caller;
  workspaceId: string | null;
  existingNames: readonly string[];
  /** 当前所在自定义文件夹(若存在则默认预填目标文件夹)。 */
  defaultFolder?: string | null;
  /** 已有自定义文件夹列表(方便快速点选)。 */
  existingFolders?: readonly string[];
  /** 开始上传后通知资产库确保该文件夹存在并可切换查看。 */
  onFolderTargeted?: (folderName: string) => void;
  onToast: (msg: string) => void;
}

/**
 * 文件夹 / 批量上传弹窗:
 * - 选择整个文件夹(webkitdirectory)时自动识别顶层文件夹名,本次上传的所有文件统一归入该文件夹;
 * - 也支持多选文件并指定或新建目标文件夹;
 * - 提交后交由全局后台上传管理器执行,关弹窗或切页均不中断上传。
 */
export function BatchUploadDialog({
  open,
  onOpenChange,
  caller,
  workspaceId,
  existingNames,
  defaultFolder = null,
  existingFolders = [],
  onFolderTargeted,
  onToast,
}: BatchUploadDialogProps) {
  const [items, setItems] = useState<PendingBatchItem[]>([]);
  const [skipped, setSkipped] = useState<string[]>([]);
  const [targetFolder, setTargetFolder] = useState<string>("");
  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const seqRef = useRef(0);

  useEffect(() => {
    if (open && items.length === 0) {
      setTargetFolder(defaultFolder ?? "");
    }
  }, [open, defaultFolder, items.length]);

  const addFiles = (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const used = new Set<string>([
      ...existingNames.map((n) => n.toLowerCase()),
      ...items.map((it) => it.name.toLowerCase()),
    ]);
    const nextItems: PendingBatchItem[] = [];
    const nextSkipped: string[] = [];
    let detectedFolder: string | null = null;

    for (const file of Array.from(fileList)) {
      const kind = classifyFileKind(file);
      if (!kind) {
        nextSkipped.push(file.webkitRelativePath || file.name || "未知文件");
        continue;
      }
      const meta = deriveBatchAssetMeta(file);
      if (!detectedFolder && meta.folder) {
        detectedFolder = meta.folder;
      }
      let candidate = meta.name;
      let suffix = 2;
      while (used.has(candidate.toLowerCase())) {
        candidate = appendDuplicateSuffix(meta.name, suffix++);
      }
      used.add(candidate.toLowerCase());
      nextItems.push({
        localId: `batch_${++seqRef.current}_${Date.now()}`,
        file,
        name: candidate,
        kind,
        size: file.size,
      });
    }

    if (detectedFolder && !targetFolder.trim()) {
      setTargetFolder(detectedFolder);
    }
    if (nextItems.length > 0) setItems((prev) => [...prev, ...nextItems]);
    if (nextSkipped.length > 0) setSkipped((prev) => [...prev, ...nextSkipped]);
    if (nextItems.length === 0 && nextSkipped.length > 0) {
      onToast(`选中的 ${nextSkipped.length} 个文件暂不支持，请传图片、视频或文档`);
    }
  };

  const handleStart = () => {
    if (!workspaceId || items.length === 0) return;
    const cleanFolder = targetFolder.trim();
    const tags = cleanFolder ? [cleanFolder] : [];
    enqueueBackgroundUploads({
      caller,
      workspaceId,
      entries: items.map((it) => ({ file: it.file, name: it.name, tags })),
      onToast,
    });
    if (cleanFolder) {
      onFolderTargeted?.(cleanFolder);
    }
    const count = items.length;
    setItems([]);
    setSkipped([]);
    setTargetFolder("");
    onOpenChange(false);
    onToast(
      cleanFolder
        ? `已开始后台上传 ${count} 个素材到「${cleanFolder}」，切页不会中断`
        : `已开始后台上传 ${count} 个素材，切页不会中断`,
    );
  };

  const videoCount = items.filter((i) => i.kind === "video").length;
  const imageCount = items.filter((i) => i.kind === "image").length;
  const docCount = items.filter((i) => i.kind === "document" || i.kind === "file").length;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[85vh] flex-col sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>文件夹 / 批量上传</DialogTitle>
          <DialogDescription>
            选择整个文件夹时会自动按该文件夹名归类，所有文件统一放进同一个文件夹；开始后会在后台持续上传。
          </DialogDescription>
        </DialogHeader>

        <button
          type="button"
          onClick={() => folderInputRef.current?.click()}
          className="flex cursor-pointer flex-col items-center gap-1.5 rounded-xl border border-dashed border-border px-4 py-5 text-center transition-colors hover:bg-muted/40"
        >
          <FolderOpen className="size-7 text-harbor" />
          <span className="text-sm font-medium text-foreground">选择文件夹上传</span>
          <span className="text-xs text-muted-foreground">
            文件夹内所有素材统一放进同一个文件夹
          </span>
        </button>

        <div className="text-center text-xs text-muted-foreground">
          或{" "}
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="cursor-pointer font-medium text-harbor hover:underline"
          >
            选择多个文件
          </button>
        </div>

        <input
          ref={(node) => {
            folderInputRef.current = node;
            node?.setAttribute("webkitdirectory", "");
          }}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            addFiles(e.currentTarget.files);
            e.currentTarget.value = "";
          }}
        />
        <input
          ref={fileInputRef}
          type="file"
          multiple
          hidden
          accept={UPLOAD_ACCEPT}
          onChange={(e) => {
            addFiles(e.currentTarget.files);
            e.currentTarget.value = "";
          }}
        />

        {/* 统一目标文件夹 */}
        <div className="space-y-1.5">
          <div className="flex items-center gap-2">
            <span className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-foreground">
              <Folder className="size-3.5 text-muted-foreground" />
              归入文件夹
            </span>
            <Input
              value={targetFolder}
              onChange={(e) => setTargetFolder(e.target.value)}
              placeholder="输入或选择文件夹名（留空则仅放进全部素材）"
              maxLength={60}
              className="h-8 text-xs"
            />
          </div>
          {existingFolders.length > 0 && (
            <div className="flex flex-wrap items-center gap-1 pl-20">
              {existingFolders.slice(0, 8).map((f) => {
                const active = targetFolder.trim() === f;
                return (
                  <button
                    key={f}
                    type="button"
                    onClick={() => setTargetFolder(active ? "" : f)}
                    className={`cursor-pointer rounded-md px-2 py-0.5 text-[11px] transition-colors ${
                      active
                        ? "bg-foreground text-background"
                        : "bg-muted text-muted-foreground hover:bg-muted/80 hover:text-foreground"
                    }`}
                  >
                    {f}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="rounded-lg bg-muted/45 px-3 py-2 text-xs text-muted-foreground">
          {items.length > 0 ? (
            <>
              已选 <b className="text-foreground">{items.length}</b> 个素材
              {videoCount > 0 ? ` · ${videoCount} 视频` : ""}
              {imageCount > 0 ? ` · ${imageCount} 图片` : ""}
              {docCount > 0 ? ` · ${docCount} 文档` : ""}
              {skipped.length > 0 ? ` · 跳过 ${skipped.length} 个不支持的文件` : ""}
            </>
          ) : (
            <span>还没有选择文件</span>
          )}
        </div>

        {items.length > 0 && (
          <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto pr-1">
            {items.map((item) => {
              const Icon =
                item.kind === "video" ? Film : item.kind === "image" ? ImageIcon : FileText;
              return (
                <div
                  key={item.localId}
                  className="flex items-center gap-2.5 rounded-lg border border-border/70 px-2.5 py-2"
                >
                  <Icon className="size-4 shrink-0 text-muted-foreground" />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-xs font-medium text-foreground" title={item.name}>
                      {item.name}
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                      {targetFolder.trim() && (
                        <span className="rounded bg-muted px-1.5 py-0.5 text-[10.5px]">
                          {targetFolder.trim()}
                        </span>
                      )}
                      <span className="tabular-nums">{formatFileSize(item.size)}</span>
                    </div>
                  </div>
                  <button
                    type="button"
                    aria-label={`移除 ${item.name}`}
                    onClick={() =>
                      setItems((prev) => prev.filter((it) => it.localId !== item.localId))
                    }
                    className="grid size-6 shrink-0 cursor-pointer place-items-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
                  >
                    <X className="size-3.5" />
                  </button>
                </div>
              );
            })}
          </div>
        )}

        <DialogFooter>
          {items.length > 0 && (
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                setItems([]);
                setSkipped([]);
              }}
            >
              清空列表
            </Button>
          )}
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            关闭
          </Button>
          <Button type="button" disabled={!workspaceId || items.length === 0} onClick={handleStart}>
            <Upload className="size-3.5" />
            开始后台上传 {items.length > 0 ? `(${items.length})` : ""}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
