import { ArrowUp, Loader2, Upload } from "lucide-react";
import { type ClipboardEvent, type DragEvent, useEffect, useRef, useState } from "react";
import { DraftAttachmentStrip, useDraftAttachments } from "@/components/chat/composer-attachments";
import {
  formatAccountsForPrompt,
  MentionPicker,
  prefetchMentions,
  SelectedAccountsStrip,
  useAtMention,
} from "@/components/chat/mention-picker";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { Caller, SocialConnection } from "@/lib/api";
import {
  buildPromptWithAssets,
  dragHasFiles,
  extractClipboardFiles,
  UPLOAD_ACCEPT,
} from "@/lib/uploads";

export interface NewPublishDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  identity: Caller;
  workspaceId: string | null;
  onSubmitPrompt: (prompt: string) => Promise<boolean>;
  onToast: (message: string) => void;
}

/**
 * 工作台「新建发布」弹窗(对齐原型体验):
 * 复用统一 MentionPicker(@ 引用素材/资料/账号)与 DraftAttachmentStrip,
 * 发送后在后台新建对话并启动回合,用户留在当前日历页。
 */
export function NewPublishDialog({
  open,
  onOpenChange,
  identity,
  workspaceId,
  onSubmitPrompt,
  onToast,
}: NewPublishDialogProps) {
  const [text, setText] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [selectedAccounts, setSelectedAccounts] = useState<SocialConnection[]>([]);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const dragDepthRef = useRef(0);
  const submittingRef = useRef(false);
  const prevWsIdRef = useRef<string | null>(workspaceId);

  const draft = useDraftAttachments({
    caller: identity,
    workspaceId,
    onError: onToast,
  });
  const mention = useAtMention(setText);

  // 打开弹窗时后台预热引用数据(素材/资料/账号),点开 @ 引用时直接命中缓存
  useEffect(() => {
    if (open && workspaceId) {
      prefetchMentions(identity, workspaceId);
    }
  }, [identity, open, workspaceId]);

  // 切换工作区时重置草稿与已选账号,避免跨工作区错引
  useEffect(() => {
    if (prevWsIdRef.current !== null && prevWsIdRef.current !== workspaceId) {
      setSelectedAccounts([]);
      setText("");
      setDragging(false);
      dragDepthRef.current = 0;
    }
    prevWsIdRef.current = workspaceId;
  }, [workspaceId]);

  const canSend =
    !submitting &&
    Boolean(workspaceId) &&
    (Boolean(text.trim()) ||
      draft.readyAssets.length > 0 ||
      selectedAccounts.length > 0 ||
      draft.uploadingCount > 0 ||
      draft.failedCount > 0);

  const handleOpenChange = (next: boolean) => {
    if (!next && (submitting || submittingRef.current)) return;
    if (!next) {
      setDragging(false);
      dragDepthRef.current = 0;
    }
    onOpenChange(next);
  };

  const handlePaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = extractClipboardFiles(e.clipboardData);
    if (files.length === 0) return;
    if (!e.clipboardData.getData("text/plain")) e.preventDefault();
    void draft.addFiles(files);
  };

  const handleDragEnter = (e: DragEvent<HTMLDivElement>) => {
    if (submitting || submittingRef.current || !workspaceId || !dragHasFiles(e.dataTransfer)) {
      return;
    }
    e.preventDefault();
    dragDepthRef.current += 1;
    setDragging(true);
  };

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (submitting || submittingRef.current || !workspaceId || !dragHasFiles(e.dataTransfer)) {
      return;
    }
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
  };

  const handleDragLeave = (e: DragEvent<HTMLDivElement>) => {
    if (!dragHasFiles(e.dataTransfer)) return;
    e.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setDragging(false);
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    if (!dragHasFiles(e.dataTransfer)) return;
    e.preventDefault();
    dragDepthRef.current = 0;
    setDragging(false);
    if (submitting || submittingRef.current || !workspaceId) return;
    const files = Array.from(e.dataTransfer.files ?? []);
    if (files.length) void draft.addFiles(files);
  };

  const handleSubmit = async () => {
    if (submittingRef.current || submitting || !workspaceId) return;
    if (draft.uploadingCount > 0) {
      onToast("文件还在上传中，请稍候再发送");
      return;
    }
    if (draft.failedCount > 0) {
      onToast("有附件上传失败，请先重试或移除后再发送");
      return;
    }
    const composedText = [text.trim(), formatAccountsForPrompt(selectedAccounts)]
      .filter(Boolean)
      .join("\n");
    const prompt = buildPromptWithAssets(composedText, draft.readyAssets);
    if (!prompt) return;

    submittingRef.current = true;
    setSubmitting(true);
    try {
      const ok = await onSubmitPrompt(prompt);
      if (ok) {
        setText("");
        draft.clear();
        setSelectedAccounts([]);
        onOpenChange(false);
      }
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        className="gap-4 p-5 sm:max-w-xl"
        onDragEnter={handleDragEnter}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
      >
        <DialogHeader className="space-y-0 pr-6 text-left">
          <DialogTitle className="text-base font-semibold text-foreground">新建发布</DialogTitle>
        </DialogHeader>

        <div
          className={`flex flex-col rounded-2xl border bg-card p-3 transition-colors ${
            dragging
              ? "border-harbor ring-2 ring-harbor/25"
              : "border-border focus-within:border-ring"
          }`}
        >
          <DraftAttachmentStrip
            items={draft.items}
            onRemove={draft.removeItem}
            onRetry={draft.retryItem}
          />
          <SelectedAccountsStrip
            accounts={selectedAccounts}
            disabled={submitting}
            onRemove={(connId) =>
              setSelectedAccounts((prev) => prev.filter((c) => c.connectionId !== connId))
            }
          />

          <textarea
            ref={textareaRef}
            rows={3}
            value={text}
            disabled={submitting}
            onChange={(e) => {
              const next = e.target.value;
              setText(next);
              mention.handleTextChange(next, e.target.selectionStart);
            }}
            onPaste={handlePaste}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "Escape" && mention.open) {
                e.preventDefault();
                mention.close();
                return;
              }
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void handleSubmit();
              }
            }}
            placeholder="比如：做成英文版，发到美区 4 个平台，标题按各账号规矩写。新视频可以直接拖进来"
            className="min-h-[84px] w-full resize-none bg-transparent text-sm leading-relaxed text-foreground outline-none placeholder:text-muted-foreground/80 disabled:opacity-60"
          />

          <div className="mt-2 flex items-center justify-between gap-2 pt-1">
            <div className="flex items-center gap-1.5">
              <MentionPicker
                identity={identity}
                workspaceId={workspaceId}
                disabled={submitting}
                open={mention.open}
                onOpenChange={mention.handleOpenChange}
                externalQuery={mention.externalQuery}
                preserveFocus={mention.preserveFocus}
                selectedAssetIds={draft.readyAssets.map((a) => a.id)}
                selectedAccountIds={selectedAccounts.map((c) => c.connectionId)}
                onSelectAsset={(asset) => {
                  mention.consumeTrigger();
                  draft.addExistingAsset(asset);
                  requestAnimationFrame(() => textareaRef.current?.focus());
                }}
                onSelectAccount={(conn) => {
                  mention.consumeTrigger();
                  setSelectedAccounts((prev) =>
                    prev.some((c) => c.connectionId === conn.connectionId) ? prev : [...prev, conn],
                  );
                  requestAnimationFrame(() => textareaRef.current?.focus());
                }}
                onError={onToast}
              />

              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept={UPLOAD_ACCEPT}
                className="hidden"
                onChange={(e) => {
                  const files = Array.from(e.target.files ?? []);
                  if (files.length) void draft.addFiles(files);
                  e.target.value = "";
                }}
              />
              <button
                type="button"
                disabled={!workspaceId || submitting}
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-40 cursor-pointer"
              >
                <Upload className="size-3.5" />
                <span>从电脑上传</span>
              </button>
            </div>

            <button
              type="button"
              disabled={!canSend}
              onClick={() => void handleSubmit()}
              aria-label="发送发布需求"
              className="grid size-8 shrink-0 place-items-center rounded-full bg-primary text-primary-foreground transition-opacity hover:opacity-90 disabled:bg-muted disabled:text-muted-foreground disabled:opacity-70 cursor-pointer"
            >
              {submitting ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <ArrowUp className="size-4" />
              )}
            </button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
