import { Check, Loader2, MessageSquare } from "lucide-react";
import { useCallback, useContext, useEffect, useState } from "react";
import { CallerContext } from "@/components/chat/caller-context";
import { PrivateReplySourceBadge } from "@/components/ops/private-reply-source-badge";
import { TranslatedText } from "@/components/ops/translated-text";
import { PlatformIcon } from "@/components/platform-icon";
import { Badge } from "@/components/ui/badge";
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
import { ApiError, type PrivateMessageItem, privateApi, type RunCard } from "@/lib/api";
import { useUiStore } from "@/store/ui";

type PrivateDmActionsCard = Extract<RunCard, { kind: "private_dm_actions" }>;

/**
 * 对话内私信卡片 + 弹窗（对齐 lumi-prototype-shadcn `dm_actions` 组件 `zN`）
 */
export function PrivateDmApprovalCard({ card }: { card: PrivateDmActionsCard }) {
  const caller = useContext(CallerContext);
  const setView = useUiStore((s) => s.setView);
  const setOpsTab = useUiStore((s) => s.setOpsTab);
  const showToast = useUiStore((s) => s.showToast);

  const [items, setItems] = useState<PrivateMessageItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [translatingIds, setTranslatingIds] = useState<Set<string>>(() => new Set());

  const handleTranslate = async (msgId: string) => {
    if (!caller || translatingIds.has(msgId)) return;
    setTranslatingIds((prev) => new Set(prev).add(msgId));
    try {
      const res = await privateApi.translateMessages(caller, card.workspaceId, [msgId]);
      const zh = res.translations?.[msgId];
      if (zh) {
        setItems((prev) => prev.map((it) => (it.id === msgId ? { ...it, textZh: zh } : it)));
      }
    } catch {
      showToast("翻译失败，稍后再试");
    } finally {
      setTranslatingIds((prev) => {
        const next = new Set(prev);
        next.delete(msgId);
        return next;
      });
    }
  };

  const load = useCallback(async () => {
    if (!caller) {
      setLoading(false);
      return;
    }
    try {
      const res = await privateApi.batchMessages(caller, card.workspaceId, card.messageIds);
      setItems(res.items);
    } catch {
      // 静默容错，卡片回退基础计数
    } finally {
      setLoading(false);
    }
  }, [caller, card.workspaceId, card.messageIds]);

  useEffect(() => {
    void load();
  }, [load]);

  const pendingItems = items.filter(
    (m) => m.status === "pending_auth" || m.status === "new" || m.status === "failed",
  );
  const pendingCount = loading ? card.messageIds.length : pendingItems.length;
  const senderPreview = items
    .map((m) => m.senderName)
    .filter(Boolean)
    .slice(0, 3)
    .join("、");

  const handleAuthorize = async (m: PrivateMessageItem) => {
    if (!caller || busyId) return;
    const text = (edits[m.id] ?? m.draftText ?? "").trim();
    if (!text) {
      showToast("回复内容不能为空");
      return;
    }
    setBusyId(m.id);
    try {
      await privateApi.authorizeMessage(caller, card.workspaceId, m.id, text);
      await load();
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : "发送失败");
    } finally {
      setBusyId(null);
    }
  };

  const handleIgnore = async (m: PrivateMessageItem) => {
    if (!caller || busyId) return;
    setBusyId(m.id);
    try {
      await privateApi.ignoreMessage(caller, card.workspaceId, m.id);
      await load();
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : "操作失败");
    } finally {
      setBusyId(null);
    }
  };

  const goWorkbenchDm = () => {
    setDialogOpen(false);
    setOpsTab("dm");
    setView("ops");
  };

  return (
    <>
      <div
        data-testid="chat-private-dm-card"
        className="soft-card flex w-full items-center gap-3.5 rounded-xl border border-border/80 bg-card px-3.5 py-2.5 shadow-2xs"
      >
        <div
          className={`grid size-9 shrink-0 place-items-center rounded-xl ${
            pendingCount > 0
              ? "bg-[var(--status-warn-bg)] text-[var(--status-warn-fg)]"
              : "bg-[var(--status-ok-bg)] text-[var(--status-ok-fg)]"
          }`}
        >
          {pendingCount > 0 ? <MessageSquare className="size-4" /> : <Check className="size-4" />}
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="text-[13px] font-semibold text-foreground">
              {card.title || "私信"}
            </span>
            {pendingCount > 0 ? (
              <Badge variant="warn">{pendingCount} 条待处理</Badge>
            ) : (
              <Badge variant="ok">已处理</Badge>
            )}
          </div>
          {senderPreview && (
            <div className="mt-0.5 truncate text-xs text-muted-foreground">{senderPreview}</div>
          )}
        </div>

        <Button
          size="xs"
          variant="outline"
          onClick={() => {
            void load();
            setDialogOpen(true);
          }}
        >
          {pendingCount > 0 ? "打开" : "查看"}
        </Button>
      </div>

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="flex max-h-[86vh] flex-col gap-0 p-0 sm:max-w-[640px]">
          <DialogHeader className="border-b border-border/60 px-5 py-4 text-left">
            <DialogTitle className="text-base">私信 · {items.length} 条</DialogTitle>
            <DialogDescription className="sr-only">查看并处理私信回复</DialogDescription>
          </DialogHeader>

          <div className="divide-y divide-border/60 overflow-y-auto">
            {items.map((m) => {
              const isPending =
                m.status === "pending_auth" || m.status === "new" || m.status === "failed";
              const val = edits[m.id] ?? m.draftText ?? "";
              const busy = busyId === m.id;
              return (
                <div key={m.id} className="space-y-2.5 px-5 py-4 text-sm">
                  <div className="flex items-center gap-2">
                    <PlatformIcon platform={m.platform} className="size-4 shrink-0" />
                    <span className="truncate font-medium text-foreground">{m.senderName}</span>
                    {m.botName && (
                      <span className="truncate text-xs text-muted-foreground">· {m.botName}</span>
                    )}
                    {m.reason && (
                      <span className="ml-auto truncate text-xs text-muted-foreground">
                        {m.reason}
                      </span>
                    )}
                  </div>

                  <div className="rounded-lg bg-muted/60 px-3 py-2 text-[13px] leading-relaxed text-foreground">
                    <TranslatedText
                      original={m.text}
                      translation={m.textZh}
                      translating={translatingIds.has(m.id)}
                      onRequestTranslate={caller ? () => void handleTranslate(m.id) : undefined}
                    />
                  </div>

                  {isPending ? (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        void handleAuthorize(m);
                      }}
                      className="flex items-center gap-2"
                    >
                      <Input
                        value={val}
                        onChange={(e) => setEdits((prev) => ({ ...prev, [m.id]: e.target.value }))}
                        disabled={busy}
                        placeholder="确认或修改回复内容…"
                        className="h-8 flex-1 text-[13px]"
                      />
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled={busy}
                        onClick={() => void handleIgnore(m)}
                      >
                        不用回
                      </Button>
                      <Button type="submit" size="sm" disabled={busy || !val.trim()}>
                        {busy && <Loader2 className="size-3.5 animate-spin" />}
                        发送
                      </Button>
                    </form>
                  ) : m.status === "ignored" ? (
                    <p className="text-xs text-muted-foreground">已标记不用回</p>
                  ) : (
                    <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                      <span className="shrink-0">已回复</span>
                      <PrivateReplySourceBadge source={m.replySource} />
                      {m.draftText && <span className="min-w-0 truncate">{m.draftText}</span>}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          <DialogFooter className="flex justify-end border-t border-border/60 px-5 py-3">
            <Button size="sm" variant="outline" onClick={goWorkbenchDm}>
              去工作台
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
