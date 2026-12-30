import { Bell, CheckCheck, ExternalLink, Loader2, Mail, MessageSquare } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { type Caller, type NotificationItem, notificationsApi } from "@/lib/api";
import { daemonApi, type LocalNotificationItem } from "../../../lib/daemon.ts";

function localToNotificationItem(n: LocalNotificationItem): NotificationItem {
  return {
    id: n.id,
    tenantId: n.tenantId,
    workspaceId: n.workspaceId,
    userId: null,
    taskId: n.taskId,
    taskRunId: null,
    kind: n.level === "error" ? "task_run_failed" : "task_run_completed",
    severity: n.level === "error" ? "error" : n.level === "warn" ? "warn" : "info",
    title: n.title,
    body: n.body,
    actionLink: null,
    metadata: {
      ...(n.conversationId ? { conversationId: n.conversationId } : {}),
      ...(n.taskId ? { taskId: n.taskId } : {}),
      source: "local",
    },
    deliveries: {},
    readAt: n.readAt,
    createdAt: n.createdAt,
    updatedAt: n.createdAt,
  };
}

function formatShortTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const now = new Date();
  const p2 = (n: number) => String(n).padStart(2, "0");
  const hm = `${p2(d.getHours())}:${p2(d.getMinutes())}`;
  if (
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  ) {
    return `今天 ${hm}`;
  }
  return `${p2(d.getMonth() + 1)}/${p2(d.getDate())} ${hm}`;
}

export function NotificationBell({
  identity,
  workspaceId,
  localWorkspaceId,
  canWrite,
  onOpenConversation,
  onOpenTasks,
}: {
  identity: Caller;
  workspaceId: string | null;
  localWorkspaceId?: string | null;
  canWrite: boolean;
  onOpenConversation: (conversationId: string, fallbackTitle: string) => void;
  onOpenTasks: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [loading, setLoading] = useState(false);
  const effectiveLocalWsId = localWorkspaceId ?? workspaceId;

  const load = useCallback(async () => {
    if (!workspaceId && !effectiveLocalWsId) {
      setItems([]);
      setUnreadCount(0);
      return;
    }
    try {
      const [cloudRes, localRes] = await Promise.all([
        workspaceId
          ? notificationsApi.list(identity, workspaceId, { limit: 30 }).catch(() => null)
          : Promise.resolve(null),
        effectiveLocalWsId
          ? daemonApi.listLocalNotifications(effectiveLocalWsId, 30).catch(() => null)
          : Promise.resolve(null),
      ]);
      const mergedMap = new Map<string, NotificationItem>();
      for (const item of cloudRes?.items ?? []) {
        mergedMap.set(item.id, item);
      }
      for (const localItem of localRes?.items ?? []) {
        mergedMap.set(localItem.id, localToNotificationItem(localItem));
      }
      const merged = [...mergedMap.values()]
        .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
        .slice(0, 40);
      setItems(merged);
      setUnreadCount(merged.filter((x) => !x.readAt).length);
    } catch {
      // 静默忽略瞬态轮询异常
    }
  }, [identity, workspaceId, effectiveLocalWsId]);

  useEffect(() => {
    void load();
    if (!workspaceId && !effectiveLocalWsId) return;
    const timer = window.setInterval(() => {
      void load();
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [load, workspaceId, effectiveLocalWsId]);

  useEffect(() => {
    if (!open) return;
    setLoading(true);
    void load().finally(() => setLoading(false));
  }, [open, load]);

  const handleMarkAllRead = async () => {
    if ((!workspaceId && !effectiveLocalWsId) || unreadCount === 0) return;
    try {
      await Promise.allSettled([
        workspaceId && canWrite ? notificationsApi.markAllRead(identity, workspaceId) : null,
        effectiveLocalWsId ? daemonApi.markAllLocalNotificationsRead(effectiveLocalWsId) : null,
      ]);
      setUnreadCount(0);
      setItems((prev) =>
        prev.map((item) => (item.readAt ? item : { ...item, readAt: new Date().toISOString() })),
      );
    } catch {
      /* ignore */
    }
  };

  const handleClickItem = async (item: NotificationItem) => {
    const isLocal = item.id.startsWith("lntf_");
    if (!item.readAt && (isLocal || canWrite)) {
      if (isLocal) {
        void daemonApi.markLocalNotificationRead(item.id).catch(() => {});
      } else {
        void notificationsApi.markRead(identity, item.id).catch(() => {});
      }
      setItems((prev) =>
        prev.map((x) => (x.id === item.id ? { ...x, readAt: new Date().toISOString() } : x)),
      );
      setUnreadCount((c) => Math.max(0, c - 1));
    }
    setOpen(false);
    const convId =
      typeof item.metadata?.conversationId === "string" && item.metadata.conversationId.trim()
        ? item.metadata.conversationId.trim()
        : null;
    if (convId) {
      onOpenConversation(convId, item.title);
    } else {
      onOpenTasks();
    }
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <button
              type="button"
              aria-label={unreadCount > 0 ? `通知中心（${unreadCount} 条未读）` : "通知中心"}
              className="relative grid size-7 cursor-pointer place-items-center rounded-md text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-foreground"
            >
              <Bell className="size-4" />
              {unreadCount > 0 && (
                <span className="absolute top-1 right-1 flex size-2 rounded-full bg-[var(--status-err-fg)] ring-2 ring-sidebar" />
              )}
            </button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent side="bottom">
          {unreadCount > 0 ? `${unreadCount} 条未读通知` : "通知中心"}
        </TooltipContent>
      </Tooltip>

      <PopoverContent align="start" sideOffset={6} className="w-[360px] overflow-hidden p-0">
        <div className="flex items-center justify-between border-b border-border/80 px-3.5 py-2.5">
          <div className="flex items-center gap-2">
            <span className="text-xs font-semibold text-foreground">任务通知</span>
            {unreadCount > 0 && (
              <Badge variant="warn" className="px-1.5 py-0 text-[10.5px]">
                {unreadCount} 未读
              </Badge>
            )}
          </div>
          {canWrite && unreadCount > 0 && (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              className="h-6 gap-1 text-[11px] text-muted-foreground"
              onClick={() => void handleMarkAllRead()}
            >
              <CheckCheck className="size-3" /> 全部已读
            </Button>
          )}
        </div>

        <div className="max-h-[380px] overflow-y-auto divide-y divide-border/60">
          {loading && items.length === 0 ? (
            <div className="flex items-center justify-center py-8 text-xs text-muted-foreground">
              <Loader2 className="mr-1.5 size-3.5 animate-spin" /> 加载中…
            </div>
          ) : items.length === 0 ? (
            <div className="px-4 py-10 text-center text-xs text-muted-foreground">
              暂无任务通知，定时任务有新产出或异常时会第一时间提醒你。
            </div>
          ) : (
            items.map((item) => {
              const unread = !item.readAt;
              const emailSent = item.deliveries?.email?.status === "sent";
              const feishuSent = item.deliveries?.feishu_webhook?.status === "sent";
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => void handleClickItem(item)}
                  className={`flex w-full cursor-pointer items-start gap-2.5 px-3.5 py-3 text-left transition-colors hover:bg-muted/50 ${
                    unread ? "bg-muted/25" : ""
                  }`}
                >
                  <span
                    className={`mt-1.5 size-2 shrink-0 rounded-full ${
                      item.severity === "error"
                        ? "bg-[var(--status-err-fg)]"
                        : item.severity === "warn"
                          ? "bg-[var(--status-warn-fg)]"
                          : unread
                            ? "bg-[var(--status-lumi-fg)]"
                            : "bg-muted-foreground/35"
                    }`}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline justify-between gap-2">
                      <span
                        className={`truncate text-xs ${
                          unread
                            ? "font-semibold text-foreground"
                            : "font-medium text-foreground/85"
                        }`}
                      >
                        {item.title}
                      </span>
                      <span className="shrink-0 text-[10.5px] tabular-nums text-muted-foreground">
                        {formatShortTime(item.createdAt)}
                      </span>
                    </div>
                    <p className="mt-0.5 line-clamp-2 text-[11.5px] leading-relaxed text-muted-foreground">
                      {item.body}
                    </p>
                    <div className="mt-1.5 flex items-center gap-2 text-[10.5px] text-muted-foreground">
                      {emailSent && (
                        <span className="inline-flex items-center gap-0.5">
                          <Mail className="size-2.5" /> 已发邮件
                        </span>
                      )}
                      {feishuSent && (
                        <span className="inline-flex items-center gap-0.5">
                          <MessageSquare className="size-2.5" /> 已推飞书
                        </span>
                      )}
                      <span className="ml-auto inline-flex items-center gap-0.5 text-foreground/70">
                        查看 <ExternalLink className="size-2.5" />
                      </span>
                    </div>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
