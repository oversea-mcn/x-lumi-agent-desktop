import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  FileText,
  Link2,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CallerContext } from "@/components/chat/caller-context";
import { PublishApprovalCard } from "@/components/chat/publish-approval-card";
import { AdsPane } from "@/components/ops/ads-pane";
import { CommentsPane } from "@/components/ops/comments-pane";
import { NewPublishDialog } from "@/components/ops/new-publish-dialog";
import { PrivateDmPane, primePrivateDmWorkspaceCache } from "@/components/ops/private-dm-pane";
import { PlatformIcon } from "@/components/platform-icon";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  type ApprovalRecord,
  adsApi,
  approvalsApi,
  type Caller,
  commentsApi,
  type Me,
} from "@/lib/api";
import { useUiStore } from "@/store/ui";

const COVER_GRADIENTS = [
  "from-slate-800/85 via-slate-700/75 to-slate-900/90",
  "from-zinc-800/85 via-stone-700/75 to-neutral-900/90",
  "from-sky-900/80 via-slate-800/80 to-slate-900/90",
  "from-emerald-950/80 via-teal-900/75 to-slate-900/90",
];

function coverGradientFor(id: string): string {
  let hash = 0;
  for (let i = 0; i < id.length; i++) hash = (hash * 31 + id.charCodeAt(i)) >>> 0;
  return (
    COVER_GRADIENTS[hash % COVER_GRADIENTS.length] ??
    "from-slate-800/85 via-slate-700/75 to-slate-900/90"
  );
}

function previewMediaOf(rec: ApprovalRecord): { url: string; kind: "image" | "video" } | null {
  if (rec.payload.coverUrl && isSafeHttpUrl(rec.payload.coverUrl)) {
    return { url: rec.payload.coverUrl, kind: "image" };
  }
  for (const item of rec.payload.media ?? []) {
    if (!item?.url || !isSafeHttpUrl(item.url)) continue;
    if (item.kind === "image") return { url: item.url, kind: "image" };
    if (item.kind === "video") return { url: item.url, kind: "video" };
  }
  return null;
}

const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

type CalendarStatus = "待审核" | "发布中" | "已排" | "已发" | "失败" | "已取消" | "已打回";

const CALENDAR_CHIP_ORDER: CalendarStatus[] = ["待审核", "失败", "发布中", "已排", "已发"];

function pad2(n: number) {
  return String(n).padStart(2, "0");
}

function keyOfDate(d: Date) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function effectiveDateOf(rec: ApprovalRecord): Date {
  const targetScheds = (rec.payload.targets ?? [])
    .map((t) => (t.scheduleAt !== undefined ? t.scheduleAt : rec.payload.scheduleAt))
    .filter((s): s is string => typeof s === "string" && s.trim().length > 0)
    .map((s) => Date.parse(s))
    .filter((ts) => Number.isFinite(ts))
    .sort((a, b) => a - b);

  if (targetScheds[0] !== undefined) return new Date(targetScheds[0]);
  const fallback = rec.signedAt ?? rec.createdAt;
  const ts = Date.parse(fallback);
  return Number.isFinite(ts) ? new Date(ts) : new Date();
}

function timeOfDate(d: Date): string {
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function displayStatusOf(rec: ApprovalRecord): CalendarStatus {
  switch (rec.status) {
    case "pending":
      return "待审核";
    case "approved":
    case "executing":
      return "发布中";
    case "succeeded": {
      const targets = rec.result?.targets ?? [];
      if (targets.some((t) => t.status === "scheduled")) return "已排";
      return "已发";
    }
    case "failed":
      return "失败";
    case "rejected":
    case "withdrawn":
      return "已打回";
  }
}

function statusChipStyle(st: CalendarStatus): string {
  switch (st) {
    case "待审核":
      return "bg-[var(--status-warn-bg)] text-[var(--status-warn-fg)]";
    case "发布中":
      return "bg-[var(--status-lumi-bg)] text-[var(--status-lumi-fg)]";
    case "已排":
      return "bg-primary/10 text-primary";
    case "已发":
      return "bg-[var(--status-ok-bg)] text-[var(--status-ok-fg)]";
    case "失败":
      return "bg-[var(--status-err-bg)] text-[var(--status-err-fg)]";
    default:
      return "bg-muted text-muted-foreground";
  }
}

function statusBadgeVariant(st: CalendarStatus): "warn" | "lumi" | "ok" | "err" | "muted" {
  switch (st) {
    case "待审核":
      return "warn";
    case "发布中":
      return "lumi";
    case "已排":
    case "已发":
      return "ok";
    case "失败":
      return "err";
    default:
      return "muted";
  }
}

function titleOf(rec: ApprovalRecord): string {
  return (
    rec.payload.title?.trim() ||
    rec.payload.body
      ?.split(/\r?\n/)
      .find((l) => l.trim())
      ?.trim()
      .slice(0, 48) ||
    "发布签核卡"
  );
}

function isSafeHttpUrl(raw: string | undefined): raw is string {
  if (!raw) return false;
  try {
    const u = new URL(raw);
    return u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
}

interface PublishedLink {
  connectionId: string;
  platform: string;
  handle?: string;
  postUrl: string;
}

interface CalendarEntry {
  rec: ApprovalRecord;
  date: Date;
  dateKey: string;
  time: string;
  status: CalendarStatus;
  title: string;
  hasRetryableFailure: boolean;
  hasCancellableSchedule: boolean;
  publishedLinks: PublishedLink[];
}

export interface OpsViewProps {
  identity: Caller;
  role: Me["role"];
  workspaceId: string | null;
  onCreatePost: (prompt: string) => Promise<boolean>;
  onPrefillNewTask?: (prompt: string) => void;
  onGoAccounts: () => void;
  onToast: (message: string) => void;
}

/**
 * 工作台（对齐原型 OpsView.tsx）：
 * 顶部 Tab 切换「发布」「评论」「广告」。
 */
export function OpsView({
  identity,
  role,
  workspaceId,
  onCreatePost,
  onPrefillNewTask,
  onGoAccounts,
  onToast,
}: OpsViewProps) {
  const opsTab = useUiStore((s) => s.opsTab);
  const setOpsTab = useUiStore((s) => s.setOpsTab);
  const setAccountsTab = useUiStore((s) => s.setAccountsTab);
  const canSign = role !== "viewer";
  const today = useMemo(() => new Date(), []);
  const todayKey = useMemo(() => keyOfDate(today), [today]);

  const [records, setRecords] = useState<ApprovalRecord[]>([]);
  const [commentsBadgeCount, setCommentsBadgeCount] = useState(0);
  const [dmBadgeCount, setDmBadgeCount] = useState(0);
  const [adFlaggedCount, setAdFlaggedCount] = useState(0);
  const opsTabRef = useRef(opsTab);
  opsTabRef.current = opsTab;
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);

  const [mode, setMode] = useState<"week" | "cal" | "list">("week");
  const [weekStart, setWeekStart] = useState(
    () => new Date(today.getFullYear(), today.getMonth(), today.getDate() - today.getDay()),
  );
  const weekEnd = useMemo(
    () => new Date(weekStart.getFullYear(), weekStart.getMonth(), weekStart.getDate() + 6),
    [weekStart],
  );
  const stepWeek = (delta: number) =>
    setWeekStart((w) => new Date(w.getFullYear(), w.getMonth(), w.getDate() + delta * 7));
  const goThisWeek = () =>
    setWeekStart(new Date(today.getFullYear(), today.getMonth(), today.getDate() - today.getDay()));

  const [calYear, setCalYear] = useState(() => today.getFullYear());
  const [calMonth, setCalMonth] = useState(() => today.getMonth());
  const [selDay, setSelDay] = useState(todayKey);
  const [calStatus, setCalStatus] = useState<CalendarStatus | "">("");
  const [filter, setFilter] = useState<"all" | "need" | "sched" | "done">("all");
  const [acctFilter, setAcctFilter] = useState("");
  const [statusOpen, setStatusOpen] = useState(false);
  const [acctOpen, setAcctOpen] = useState(false);

  const loadApprovals = useCallback(async () => {
    if (!workspaceId) {
      setRecords([]);
      return;
    }
    setLoading(true);
    try {
      const list = await approvalsApi.list(identity, workspaceId, { limit: 200 });
      setRecords(list.filter((r) => r.kind === "publish" && r.status !== "withdrawn"));
    } catch (err) {
      onToast(err instanceof Error ? err.message : "读取发布排期失败");
    } finally {
      setLoading(false);
    }
  }, [identity, onToast, workspaceId]);

  useEffect(() => {
    setAcctFilter("");
    setDetailId(null);
    void loadApprovals();
  }, [loadApprovals]);

  // 切换工作区且当前不在「评论」Tab 时预拉一次本地库里的未读/待处理评论数(不打上游平台)
  useEffect(() => {
    setCommentsBadgeCount(0);
    if (!workspaceId) return;
    if (opsTabRef.current === "comments") return;
    let cancelled = false;
    commentsApi
      .list(identity, workspaceId, { limit: 1 })
      .then((res) => {
        if (!cancelled) {
          const totalPending = Object.values(res.pendingByConnection).reduce((a, b) => a + b, 0);
          setCommentsBadgeCount(res.unreadTotal > 0 ? res.unreadTotal : totalPending);
        }
      })
      .catch(() => {
        if (!cancelled) setCommentsBadgeCount(0);
      });
    return () => {
      cancelled = true;
    };
  }, [identity, workspaceId]);

  // 切换工作区且当前不在「私信」Tab 时预热本地库里的私信列表与首条对话(纯本地库查询,切 Tab 秒开)
  useEffect(() => {
    setDmBadgeCount(0);
    if (!workspaceId) return;
    if (opsTabRef.current === "dm") return;
    let cancelled = false;
    primePrivateDmWorkspaceCache(identity, workspaceId)
      .then((res) => {
        if (!cancelled) {
          setDmBadgeCount(res.pendingCount);
        }
      })
      .catch(() => {
        if (!cancelled) setDmBadgeCount(0);
      });
    return () => {
      cancelled = true;
    };
  }, [identity, workspaceId]);

  // 仅在切换工作区且当前不在「广告」Tab 时预拉一次异常广告组数,切 Tab 不重复打上游
  useEffect(() => {
    if (!workspaceId) {
      setAdFlaggedCount(0);
      return;
    }
    if (opsTabRef.current === "ads") return;
    let cancelled = false;
    adsApi
      .listAds(identity, workspaceId)
      .then((res) => {
        if (!cancelled) {
          setAdFlaggedCount(res.ads.filter((a) => a.enabled && Boolean(a.flag)).length);
        }
      })
      .catch(() => {
        if (!cancelled) setAdFlaggedCount(0);
      });
    return () => {
      cancelled = true;
    };
  }, [identity, workspaceId]);

  // 有执行中的发布卡时定期刷新列表
  const hasExecuting = records.some((r) => r.status === "executing" || r.status === "approved");
  useEffect(() => {
    if (!hasExecuting) return;
    const timer = setInterval(() => {
      void loadApprovals();
    }, 5000);
    return () => clearInterval(timer);
  }, [hasExecuting, loadApprovals]);

  const upsertRecord = useCallback((updated: ApprovalRecord) => {
    setRecords((prev) =>
      updated.status === "withdrawn"
        ? prev.filter((r) => r.id !== updated.id)
        : prev.map((r) => (r.id === updated.id ? updated : r)),
    );
  }, []);

  const handleQuickSign = async (rec: ApprovalRecord) => {
    setBusyId(rec.id);
    try {
      const updated = await approvalsApi.sign(identity, rec.id, rec.version);
      upsertRecord(updated);
      onToast(updated.status === "failed" ? "部分账号发布失败,请查看详情" : "已通过审核并提交发布");
    } catch (err) {
      onToast(err instanceof Error ? err.message : "签核失败");
      void loadApprovals();
    } finally {
      setBusyId(null);
    }
  };

  const handleQuickRetry = async (rec: ApprovalRecord) => {
    setBusyId(rec.id);
    try {
      const updated = await approvalsApi.retry(identity, rec.id, rec.version);
      upsertRecord(updated);
      onToast(updated.status === "succeeded" ? "重新发布成功" : "已重新提交失败账号");
    } catch (err) {
      onToast(err instanceof Error ? err.message : "重发失败");
      void loadApprovals();
    } finally {
      setBusyId(null);
    }
  };

  const handleQuickCancelSchedule = async (rec: ApprovalRecord, connectionId?: string) => {
    setBusyId(rec.id);
    try {
      const updated = await approvalsApi.cancelSchedule(identity, rec.id, {
        version: rec.version,
        ...(connectionId ? { connectionId } : {}),
      });
      upsertRecord(updated);
      const hasPartialFail = updated.result?.targets?.some(
        (t) => t.status === "scheduled" && Boolean(t.error),
      );
      onToast(hasPartialFail ? "部分账号取消排期失败，请打开详情查看" : "已取消排期");
    } catch (err) {
      onToast(err instanceof Error ? err.message : "取消排期失败");
      void loadApprovals();
    } finally {
      setBusyId(null);
    }
  };

  const entries = useMemo<CalendarEntry[]>(
    () =>
      records.map((rec) => {
        const date = effectiveDateOf(rec);
        return {
          rec,
          date,
          dateKey: keyOfDate(date),
          time: timeOfDate(date),
          status: displayStatusOf(rec),
          title: titleOf(rec),
          hasRetryableFailure:
            rec.status === "failed" &&
            Boolean(rec.result?.targets?.some((t) => t.status === "failed")),
          hasCancellableSchedule:
            (rec.status === "succeeded" || rec.status === "failed") &&
            Boolean(
              rec.result?.targets?.some(
                (t) => t.status === "scheduled" && Boolean(t.scheduleJobId),
              ),
            ),
          publishedLinks: (rec.result?.targets ?? [])
            .filter(
              (t): t is typeof t & { postUrl: string } =>
                t.status === "succeeded" && isSafeHttpUrl(t.postUrl),
            )
            .map((t) => ({
              connectionId: t.connectionId,
              platform: t.platform,
              handle: t.handle,
              postUrl: t.postUrl,
            })),
        };
      }),
    [records],
  );

  const accountOptions = useMemo(() => {
    const map = new Map<string, { key: string; platform: string; label: string }>();
    for (const e of entries) {
      for (const t of e.rec.payload.targets ?? []) {
        const key = `${t.connectionId}`;
        if (!map.has(key)) {
          map.set(key, {
            key,
            platform: t.platform,
            label: t.handle || t.platform,
          });
        }
      }
    }
    return [...map.values()];
  }, [entries]);

  const activeAccountOpt = useMemo(
    () => accountOptions.find((a) => a.key === acctFilter) ?? null,
    [accountOptions, acctFilter],
  );

  const accountEntries = useMemo(
    () =>
      acctFilter
        ? entries.filter((e) =>
            (e.rec.payload.targets ?? []).some((t) => t.connectionId === acctFilter),
          )
        : entries,
    [entries, acctFilter],
  );

  const allAtomicRows = useMemo(() => {
    return accountEntries
      .flatMap((row) => {
        const targets = (row.rec.payload.targets ?? []).filter(
          (t) => !acctFilter || t.connectionId === acctFilter,
        );
        const effectiveTargets =
          targets.length > 0
            ? targets
            : [
                {
                  connectionId: row.rec.id,
                  platform: "social",
                  handle: "未指定账号",
                  scheduleAt: undefined,
                },
              ];
        return effectiveTargets.map((t) => {
          const resTarget = row.rec.result?.targets?.find(
            (rt) => rt.connectionId === t.connectionId,
          );
          let rowStatus: CalendarStatus = row.status;
          if (resTarget?.status === "failed") rowStatus = "失败";
          else if (resTarget?.status === "scheduled") rowStatus = "已排";
          else if (resTarget?.status === "succeeded") rowStatus = "已发";
          else if (resTarget?.status === "cancelled") rowStatus = "已取消";
          else if (resTarget?.status === "processing" || resTarget?.status === "unconfirmed") {
            rowStatus = "发布中";
          }
          const targetSchedRaw = t.scheduleAt ?? row.rec.payload.scheduleAt;
          const targetSchedTs =
            typeof targetSchedRaw === "string" && targetSchedRaw.trim()
              ? Date.parse(targetSchedRaw)
              : Number.NaN;
          const targetDate = Number.isFinite(targetSchedTs) ? new Date(targetSchedTs) : row.date;
          const postUrl =
            resTarget?.status === "succeeded" && isSafeHttpUrl(resTarget.postUrl)
              ? resTarget.postUrl
              : null;
          return {
            key: `${row.rec.id}|${t.connectionId}`,
            row,
            target: t,
            targetDate,
            rowDateKey: keyOfDate(targetDate),
            rowTime: timeOfDate(targetDate),
            rowStatus,
            errorHint: resTarget?.error ?? null,
            postUrl,
            canCancelThis: resTarget?.status === "scheduled" && Boolean(resTarget.scheduleJobId),
          };
        });
      })
      .sort((a, b) => b.targetDate.getTime() - a.targetDate.getTime());
  }, [accountEntries, acctFilter]);

  const atomicListRows = useMemo(
    () =>
      allAtomicRows.filter((item) => {
        if (filter === "need") return item.rowStatus === "待审核" || item.rowStatus === "失败";
        if (filter === "sched") return item.rowStatus === "已排" || item.rowStatus === "发布中";
        if (filter === "done") return item.rowStatus === "已发";
        return true;
      }),
    [allAtomicRows, filter],
  );

  const statusOptions = useMemo(() => {
    const sourceStatuses =
      mode === "list" ? allAtomicRows.map((r) => r.rowStatus) : accountEntries.map((e) => e.status);
    return [
      { id: "all" as const, label: "全部状态", count: sourceStatuses.length },
      {
        id: "need" as const,
        label: "要你处理",
        count: sourceStatuses.filter((st) => st === "待审核" || st === "失败").length,
      },
      {
        id: "sched" as const,
        label: "已排",
        count: sourceStatuses.filter((st) => st === "已排" || st === "发布中").length,
      },
      {
        id: "done" as const,
        label: "已发",
        count: sourceStatuses.filter((st) => st === "已发").length,
      },
    ];
  }, [mode, allAtomicRows, accountEntries]);
  const activeStatusOpt = statusOptions.find((o) => o.id === filter) ?? {
    id: "all" as const,
    label: "全部状态",
    count: accountEntries.length,
  };
  const needCount = statusOptions[1]?.count ?? 0;

  const filteredEntries = useMemo(
    () =>
      accountEntries.filter((e) => {
        if (filter === "need") return e.status === "待审核" || e.status === "失败";
        if (filter === "sched") return e.status === "已排" || e.status === "发布中";
        if (filter === "done") return e.status === "已发";
        return true;
      }),
    [accountEntries, filter],
  );

  const byDay = useMemo(() => {
    const map: Record<string, CalendarEntry[]> = {};
    for (const e of filteredEntries) {
      const list = map[e.dateKey];
      if (list) list.push(e);
      else map[e.dateKey] = [e];
    }
    for (const arr of Object.values(map)) {
      arr.sort((a, b) => a.time.localeCompare(b.time));
    }
    return map;
  }, [filteredEntries]);

  const monthKey = `${calYear}-${pad2(calMonth + 1)}`;
  const monthEntries = useMemo(
    () => filteredEntries.filter((e) => e.dateKey.startsWith(monthKey)),
    [filteredEntries, monthKey],
  );

  const weekDays = useMemo(
    () =>
      Array.from(
        { length: 7 },
        (_, i) => new Date(weekStart.getFullYear(), weekStart.getMonth(), weekStart.getDate() + i),
      ),
    [weekStart],
  );

  const firstDay = new Date(calYear, calMonth, 1);
  const offset = firstDay.getDay();
  const daysInMonth = new Date(calYear, calMonth + 1, 0).getDate();
  const weeks = Math.ceil((offset + daysInMonth) / 7);

  const cells = useMemo(() => {
    const arr: { date: Date; key: string; outside: boolean }[] = [];
    for (let i = 0; i < weeks * 7; i++) {
      const d = new Date(calYear, calMonth, 1 - offset + i);
      arr.push({
        date: d,
        key: keyOfDate(d),
        outside: d.getMonth() !== calMonth,
      });
    }
    return arr;
  }, [calYear, calMonth, offset, weeks]);

  const dayRows = byDay[selDay] ?? [];
  const selectedRows = dayRows.filter((r) => !calStatus || r.status === calStatus);
  const [sy, sm, sd] = selDay.split("-").map(Number);
  const selWeekday = WEEKDAYS[new Date(sy ?? 2026, (sm ?? 1) - 1, sd ?? 1).getDay()];

  const upcoming = useMemo(
    () =>
      Object.keys(byDay)
        .sort()
        .filter((k) => k > selDay)
        .flatMap((k) => (byDay[k] ?? []).map((item) => ({ k, item })))
        .slice(0, 3),
    [byDay, selDay],
  );

  const stepMonth = (delta: number) => {
    const d = new Date(calYear, calMonth + delta, 1);
    setCalYear(d.getFullYear());
    setCalMonth(d.getMonth());
  };

  const goToday = () => {
    setCalYear(today.getFullYear());
    setCalMonth(today.getMonth());
    setSelDay(todayKey);
    setCalStatus("");
  };

  const pubNeedCount = useMemo(
    () => entries.filter((e) => e.status === "待审核" || e.status === "失败").length,
    [entries],
  );

  if (!workspaceId) {
    return (
      <div className="flex h-full items-center justify-center p-6 text-sm text-muted-foreground">
        请先选择一个工作区
      </div>
    );
  }

  const isWinOverlay =
    typeof window !== "undefined" &&
    (window as { lumiDesktop?: { platform?: string } }).lumiDesktop?.platform === "win32";

  return (
    <CallerContext.Provider value={identity}>
      <div className="h-full overflow-y-auto px-7 py-5 [scrollbar-gutter:stable]">
        <div className="mx-auto flex w-full max-w-[1280px] flex-col gap-4">
          {/* 顶部一行：工作台 + 下划线 Tab + 右侧操作（Windows 留出右上角窗口按钮边距） */}
          <div
            className={`flex min-h-11 flex-wrap items-stretch justify-between gap-3 border-b border-border/80 ${
              isWinOverlay ? "pr-[148px]" : ""
            }`}
          >
            <div className="flex flex-wrap items-stretch gap-4">
              <h1 className="flex items-center pt-0.5 pb-2.5 text-[20px] font-semibold tracking-tight text-foreground">
                工作台
              </h1>
              <span className="mb-1.5 h-4 w-px self-center bg-border" aria-hidden />
              <div role="tablist" aria-label="工作台模块" className="flex items-stretch gap-5">
                <button
                  type="button"
                  role="tab"
                  aria-selected={opsTab === "publish"}
                  data-testid="ops-tab-publish"
                  onClick={() => setOpsTab("publish")}
                  className={`relative inline-flex cursor-pointer items-center gap-1.5 px-0.5 pt-1 pb-2.5 text-[14px] transition-colors ${
                    opsTab === "publish"
                      ? "font-semibold text-foreground after:absolute after:inset-x-0 after:-bottom-px after:h-[2px] after:rounded-full after:bg-foreground"
                      : "font-medium text-muted-foreground hover:text-foreground"
                  }`}
                >
                  发布
                  {pubNeedCount > 0 && (
                    <span className="text-xs font-normal tabular-nums text-muted-foreground/80">
                      {pubNeedCount}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={opsTab === "comments"}
                  data-testid="ops-tab-comments"
                  onClick={() => setOpsTab("comments")}
                  className={`relative inline-flex cursor-pointer items-center gap-1.5 px-0.5 pt-1 pb-2.5 text-[14px] transition-colors ${
                    opsTab === "comments"
                      ? "font-semibold text-foreground after:absolute after:inset-x-0 after:-bottom-px after:h-[2px] after:rounded-full after:bg-foreground"
                      : "font-medium text-muted-foreground hover:text-foreground"
                  }`}
                >
                  评论
                  {commentsBadgeCount > 0 && (
                    <span
                      data-testid="ops-tab-comments-badge"
                      className="text-xs font-normal tabular-nums text-muted-foreground/80"
                    >
                      {commentsBadgeCount > 99 ? "99+" : commentsBadgeCount}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={opsTab === "dm"}
                  data-testid="ops-tab-dm"
                  onClick={() => setOpsTab("dm")}
                  className={`relative inline-flex cursor-pointer items-center gap-1.5 px-0.5 pt-1 pb-2.5 text-[14px] transition-colors ${
                    opsTab === "dm"
                      ? "font-semibold text-foreground after:absolute after:inset-x-0 after:-bottom-px after:h-[2px] after:rounded-full after:bg-foreground"
                      : "font-medium text-muted-foreground hover:text-foreground"
                  }`}
                >
                  私信
                  {dmBadgeCount > 0 && (
                    <span
                      data-testid="ops-tab-dm-badge"
                      className="text-xs font-normal tabular-nums text-muted-foreground/80"
                    >
                      {dmBadgeCount > 99 ? "99+" : dmBadgeCount}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={opsTab === "ads"}
                  data-testid="ops-tab-ads"
                  onClick={() => setOpsTab("ads")}
                  className={`relative inline-flex cursor-pointer items-center gap-1.5 px-0.5 pt-1 pb-2.5 text-[14px] transition-colors ${
                    opsTab === "ads"
                      ? "font-semibold text-foreground after:absolute after:inset-x-0 after:-bottom-px after:h-[2px] after:rounded-full after:bg-foreground"
                      : "font-medium text-muted-foreground hover:text-foreground"
                  }`}
                >
                  广告
                  {adFlaggedCount > 0 && (
                    <span
                      data-testid="ops-tab-ads-badge"
                      className="text-xs font-normal tabular-nums text-muted-foreground/80"
                    >
                      {adFlaggedCount}
                    </span>
                  )}
                </button>
              </div>
            </div>

            {opsTab === "publish" && canSign && (
              <div className="pb-2">
                <Button
                  size="sm"
                  className="h-8"
                  disabled={!workspaceId}
                  onClick={() => setCreateOpen(true)}
                >
                  <Plus className="size-3.5" /> 新建发布
                </Button>
              </div>
            )}
          </div>

          <div className="space-y-4">
            {opsTab === "comments" ? (
              <CommentsPane
                identity={identity}
                role={role}
                workspaceId={workspaceId}
                onGoAccounts={() => {
                  setAccountsTab("social");
                  onGoAccounts();
                }}
                onToast={onToast}
                onBadgeCountChange={setCommentsBadgeCount}
              />
            ) : opsTab === "dm" ? (
              <PrivateDmPane
                identity={identity}
                role={role}
                workspaceId={workspaceId}
                onGoAccounts={() => {
                  setAccountsTab("chat");
                  onGoAccounts();
                }}
                onToast={onToast}
                onBadgeCountChange={setDmBadgeCount}
              />
            ) : opsTab === "ads" ? (
              <AdsPane
                identity={identity}
                role={role}
                workspaceId={workspaceId}
                onGoAccounts={() => {
                  setAccountsTab("ads");
                  onGoAccounts();
                }}
                onCreateAd={onPrefillNewTask}
                onToast={onToast}
                onFlaggedCountChange={setAdFlaggedCount}
              />
            ) : (
              <div className="space-y-3.5">
                {/* Meta 风格三栏日历顶栏：左「周/月/列表 + ‹ 今天 ›」，中「12 月 2026年」，右「状态 + 账号筛选 + 刷新」 */}
                <div className="grid grid-cols-1 items-center gap-3 md:grid-cols-[1fr_auto_1fr]">
                  {/* 左：周/月/列表切换 + 翻页 */}
                  <div className="flex items-center gap-2">
                    <div className="inline-flex h-8 items-center rounded-lg bg-muted p-0.5 text-xs">
                      {(
                        [
                          ["week", "周"],
                          ["cal", "月"],
                          ["list", "列表"],
                        ] as const
                      ).map(([k, label]) => (
                        <button
                          key={k}
                          type="button"
                          onClick={() => setMode(k)}
                          className={`h-7 cursor-pointer rounded-md px-3 transition-colors ${
                            mode === k
                              ? "bg-card font-medium text-foreground shadow-xs"
                              : "text-muted-foreground hover:text-foreground"
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>

                    {mode !== "list" && (
                      <div className="inline-flex items-center gap-0.5">
                        <button
                          type="button"
                          aria-label={mode === "week" ? "上一周" : "上个月"}
                          onClick={() => (mode === "week" ? stepWeek(-1) : stepMonth(-1))}
                          className="grid size-7 cursor-pointer place-items-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                        >
                          <ChevronLeft className="size-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => (mode === "week" ? goThisWeek() : goToday())}
                          className="h-7 cursor-pointer rounded-md px-2 text-xs font-medium text-foreground/85 transition-colors hover:bg-muted hover:text-foreground"
                        >
                          今天
                        </button>
                        <button
                          type="button"
                          aria-label={mode === "week" ? "下一周" : "下个月"}
                          onClick={() => (mode === "week" ? stepWeek(1) : stepMonth(1))}
                          className="grid size-7 cursor-pointer place-items-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                        >
                          <ChevronRight className="size-4" />
                        </button>
                      </div>
                    )}
                  </div>

                  {/* 中：居中年月标题 */}
                  <div className="text-center">
                    {mode === "week" ? (
                      <div className="inline-flex items-baseline gap-1.5 text-[15px] tabular-nums">
                        <span className="font-semibold text-foreground">
                          {weekStart.getMonth() + 1} 月
                          {weekEnd.getMonth() !== weekStart.getMonth()
                            ? ` – ${weekEnd.getMonth() + 1} 月`
                            : ""}
                        </span>
                        <span className="font-normal text-foreground/80">
                          {weekStart.getFullYear()}年
                        </span>
                      </div>
                    ) : mode === "cal" ? (
                      <div className="inline-flex items-baseline gap-1.5 text-[15px] tabular-nums">
                        <span className="font-semibold text-foreground">{calMonth + 1} 月</span>
                        <span className="font-normal text-foreground/80">{calYear}年</span>
                      </div>
                    ) : null}
                  </div>

                  {/* 右：状态筛选 + 账号筛选 + 刷新 */}
                  <div className="flex flex-wrap items-center justify-end gap-2">
                    <Popover open={statusOpen} onOpenChange={setStatusOpen}>
                      <PopoverTrigger asChild>
                        <Button size="sm" variant="outline" className="h-8 gap-1.5 text-xs">
                          {needCount > 0 && (filter === "all" || filter === "need") && (
                            <span className="size-1.5 rounded-full bg-[var(--status-warn-fg)]" />
                          )}
                          <span>{activeStatusOpt.label}</span>
                          <span className="tabular-nums text-muted-foreground">
                            ({activeStatusOpt.count})
                          </span>
                          <ChevronDown className="size-3.5 text-muted-foreground" />
                        </Button>
                      </PopoverTrigger>
                      <PopoverContent align="end" className="w-44 p-1">
                        {statusOptions.map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => {
                              setFilter(opt.id);
                              setStatusOpen(false);
                            }}
                            className={`flex w-full cursor-pointer items-center justify-between rounded-md px-2.5 py-1.5 text-left text-xs hover:bg-muted ${
                              filter === opt.id
                                ? "bg-muted font-medium text-foreground"
                                : "text-foreground/80"
                            }`}
                          >
                            <span>{opt.label}</span>
                            <span className="tabular-nums text-[11px] text-muted-foreground">
                              {opt.count}
                            </span>
                          </button>
                        ))}
                      </PopoverContent>
                    </Popover>

                    {accountOptions.length > 0 && (
                      <Popover open={acctOpen} onOpenChange={setAcctOpen}>
                        <PopoverTrigger asChild>
                          <Button size="sm" variant="outline" className="h-8 gap-1.5 text-xs">
                            {activeAccountOpt ? (
                              <>
                                <PlatformIcon
                                  platform={activeAccountOpt.platform}
                                  className="size-3.5"
                                />
                                <span className="max-w-28 truncate">{activeAccountOpt.label}</span>
                              </>
                            ) : (
                              "全部账号"
                            )}
                            <ChevronDown className="size-3.5 text-muted-foreground" />
                          </Button>
                        </PopoverTrigger>
                        <PopoverContent align="end" className="w-56 p-1">
                          <button
                            type="button"
                            onClick={() => {
                              setAcctFilter("");
                              setAcctOpen(false);
                            }}
                            className={`flex w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs hover:bg-muted ${
                              !acctFilter ? "bg-muted font-medium" : ""
                            }`}
                          >
                            <span className="size-3.5" />
                            <span>全部账号</span>
                          </button>
                          {accountOptions.map((opt) => (
                            <button
                              key={opt.key}
                              type="button"
                              onClick={() => {
                                setAcctFilter(opt.key);
                                setAcctOpen(false);
                              }}
                              className={`flex w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs hover:bg-muted ${
                                acctFilter === opt.key ? "bg-muted font-medium" : ""
                              }`}
                            >
                              <PlatformIcon
                                platform={opt.platform}
                                className="size-3.5 shrink-0 text-muted-foreground"
                              />
                              <span className="truncate">{opt.label}</span>
                            </button>
                          ))}
                        </PopoverContent>
                      </Popover>
                    )}

                    <Button
                      size="sm"
                      variant="outline"
                      disabled={loading}
                      aria-label="刷新发布排期"
                      title="刷新发布排期"
                      onClick={() => void loadApprovals()}
                      className="h-8 px-2.5 text-xs"
                    >
                      <RefreshCw className={`size-3.5 ${loading ? "animate-spin" : ""}`} />
                    </Button>
                  </div>
                </div>

                {/* 1. 周视图（默认，对齐 Meta Business Suite Planner 与最新原型） */}
                {mode === "week" ? (
                  <div className="soft-card grid grid-cols-7 overflow-hidden">
                    {weekDays.map((d) => {
                      const key = keyOfDate(d);
                      const isToday = key === todayKey;
                      return (
                        <div key={key} className="border-b border-border/60 px-1.5 py-2">
                          <div
                            className={`flex h-6 w-full items-center justify-center rounded-md text-xs tabular-nums ${
                              isToday
                                ? "bg-foreground font-medium text-background"
                                : "text-muted-foreground"
                            }`}
                          >
                            {WEEKDAYS[d.getDay()]} {d.getDate()}日
                          </div>
                        </div>
                      );
                    })}
                    {weekDays.map((d, idx) => {
                      const key = keyOfDate(d);
                      const isToday = key === todayKey;
                      const items = byDay[key] ?? [];
                      return (
                        <div
                          key={key}
                          className={`group/day flex min-h-[460px] min-w-0 flex-col gap-1.5 p-1.5 hover:bg-muted/25 ${
                            idx === 0 ? "" : "border-l border-border/60"
                          } ${isToday ? "bg-muted/20" : ""}`}
                        >
                          {items.map((row) => {
                            const media = previewMediaOf(row.rec);
                            const targets = row.rec.payload.targets ?? [];
                            return (
                              <button
                                key={row.rec.id}
                                type="button"
                                onClick={() => setDetailId(row.rec.id)}
                                className="cursor-pointer overflow-hidden rounded-lg border border-border bg-card text-left transition-shadow hover:shadow-md"
                              >
                                <div
                                  className={`relative h-20 overflow-hidden bg-gradient-to-br ${coverGradientFor(row.rec.id)}`}
                                >
                                  {media?.kind === "image" && (
                                    <img
                                      src={media.url}
                                      alt={row.title}
                                      className="size-full object-cover"
                                    />
                                  )}
                                  <span className="absolute top-1.5 left-1.5 rounded bg-black/55 px-1.5 text-[11px] text-white tabular-nums">
                                    {row.time}
                                  </span>
                                  <span className="absolute top-1.5 right-1.5 flex gap-0.5">
                                    {targets.slice(0, 4).map((t) => {
                                      const failed =
                                        row.rec.result?.targets?.find(
                                          (rt) => rt.connectionId === t.connectionId,
                                        )?.status === "failed";
                                      return (
                                        <span
                                          key={t.connectionId}
                                          className={`grid size-4 place-items-center rounded ${
                                            failed
                                              ? "bg-[var(--status-err-bg)] text-[var(--status-err-fg)]"
                                              : "bg-white/85 text-foreground/75"
                                          }`}
                                        >
                                          <PlatformIcon
                                            platform={t.platform}
                                            className="size-2.5"
                                          />
                                        </span>
                                      );
                                    })}
                                  </span>
                                  {media?.kind !== "image" && (
                                    <span className="absolute inset-0 m-auto grid size-6 place-items-center rounded-full bg-black/30 text-white">
                                      {media?.kind === "video" ? (
                                        <Play className="ml-px size-3 fill-current" />
                                      ) : (
                                        <FileText className="size-3" />
                                      )}
                                    </span>
                                  )}
                                </div>
                                <div className="space-y-1 px-2 py-1.5">
                                  <div className="truncate text-xs font-medium text-foreground">
                                    {row.title}
                                  </div>
                                  <Badge variant={statusBadgeVariant(row.status)}>
                                    {row.status === "待审核" ? "待审批" : row.status}
                                  </Badge>
                                </div>
                              </button>
                            );
                          })}
                          {canSign && (
                            <button
                              type="button"
                              onClick={() => setCreateOpen(true)}
                              className="cursor-pointer rounded-md border border-dashed border-border py-1 text-[11px] text-muted-foreground opacity-0 transition-opacity hover:border-foreground/30 hover:text-foreground focus-visible:opacity-100 group-hover/day:opacity-100"
                            >
                              ＋ 新建发布
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                ) : mode === "cal" ? (
                  <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_310px]">
                    {/* 左侧月历 */}
                    <div className="soft-card overflow-hidden">
                      <div className="grid grid-cols-7 border-b border-border/60 bg-muted/35 text-center text-[11px] font-medium text-muted-foreground">
                        {WEEKDAYS.map((w) => (
                          <div key={w} className="py-2">
                            {w}
                          </div>
                        ))}
                      </div>

                      <div className="grid grid-cols-7 divide-x divide-y divide-border/50">
                        {cells.map(({ date, key, outside }) => {
                          const list = outside ? [] : (byDay[key] ?? []);
                          const isSelected = key === selDay;
                          const isToday = key === todayKey;
                          const statuses = CALENDAR_CHIP_ORDER.map((st) => ({
                            st,
                            items: list.filter((x) => x.status === st),
                          })).filter((x) => x.items.length > 0);

                          const selectThisDay = () => {
                            if (outside) {
                              setCalYear(date.getFullYear());
                              setCalMonth(date.getMonth());
                            }
                            setSelDay(key);
                            setCalStatus("");
                          };

                          return (
                            <div
                              key={key}
                              className={`group/cell flex min-h-[104px] flex-col gap-1.5 p-2 transition-colors ${
                                outside
                                  ? "bg-muted/25 text-muted-foreground/50"
                                  : isSelected
                                    ? "bg-muted/45 ring-1 ring-inset ring-foreground/35"
                                    : "hover:bg-muted/35"
                              }`}
                            >
                              <div className="flex items-center justify-between gap-1">
                                <button
                                  type="button"
                                  onClick={selectThisDay}
                                  className="flex items-center gap-1.5 text-left cursor-pointer"
                                >
                                  <span
                                    className={`font-mono text-xs tabular-nums ${
                                      isToday
                                        ? "rounded-full bg-primary px-1.5 py-0.5 font-semibold text-primary-foreground"
                                        : "font-medium"
                                    }`}
                                  >
                                    {pad2(date.getDate())}
                                  </span>
                                  {isToday && (
                                    <span className="text-[10px] font-medium text-primary">
                                      今天
                                    </span>
                                  )}
                                </button>
                                {!outside && canSign && (
                                  <button
                                    type="button"
                                    title={`在 ${date.getMonth() + 1}月${date.getDate()}日 新建发布`}
                                    aria-label={`在 ${date.getMonth() + 1}月${date.getDate()}日 新建发布`}
                                    onClick={() => setCreateOpen(true)}
                                    className="grid size-6 shrink-0 cursor-pointer place-items-center rounded-md border border-border/90 bg-card text-foreground/80 opacity-0 shadow-2xs transition-all hover:border-foreground/40 hover:bg-muted/60 hover:text-foreground focus-visible:opacity-100 group-hover/cell:opacity-100"
                                  >
                                    <Plus className="size-3.5" />
                                  </button>
                                )}
                              </div>

                              <div className="flex flex-col gap-1">
                                {statuses.map(({ st, items }) => (
                                  <button
                                    key={st}
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setSelDay(key);
                                      setCalStatus(selDay === key && calStatus === st ? "" : st);
                                    }}
                                    className={`flex items-center justify-between gap-1 rounded px-1.5 py-0.5 text-left text-[10px] font-medium transition-opacity hover:opacity-85 cursor-pointer ${statusChipStyle(st)}`}
                                    title={items.map((x) => x.title).join("、")}
                                  >
                                    <span className="truncate">{st}</span>
                                    <span className="font-mono font-bold tabular-nums">
                                      {items.length}
                                    </span>
                                  </button>
                                ))}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>

                    {/* 右侧当日排期侧边栏 */}
                    <aside className="soft-card flex flex-col divide-y divide-border/60 overflow-hidden">
                      <div className="flex items-center justify-between px-4 py-3.5">
                        <div className="flex items-baseline gap-2.5">
                          <span className="font-mono text-3xl font-bold leading-none tabular-nums">
                            {pad2(sd ?? 1)}
                          </span>
                          <div className="text-xs text-muted-foreground">
                            <div className="font-medium text-foreground">
                              {sm} 月 · {selWeekday}
                            </div>
                            <div>
                              {calStatus || "当天安排"} · {selectedRows.length} 条
                            </div>
                          </div>
                        </div>
                        {calStatus && (
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => setCalStatus("")}
                            className="h-7 px-2 text-xs"
                          >
                            看全部
                          </Button>
                        )}
                      </div>

                      <div className="max-h-[340px] space-y-2.5 overflow-y-auto p-3.5">
                        {selectedRows.length === 0 ? (
                          <p className="py-6 text-center text-xs text-muted-foreground">
                            {calStatus ? `当天没有「${calStatus}」内容` : "这一天还没有安排发布"}
                          </p>
                        ) : (
                          selectedRows.map((row) => {
                            const targets = row.rec.payload.targets ?? [];
                            const isBusy = busyId === row.rec.id;
                            const firstErr = row.rec.result?.targets?.find((t) => t.error)?.error;
                            return (
                              <div
                                key={row.rec.id}
                                className="space-y-2 rounded-xl bg-muted/45 p-3 text-xs"
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <span className="font-mono text-muted-foreground tabular-nums">
                                    {row.time}
                                  </span>
                                  <Badge variant={statusBadgeVariant(row.status)}>
                                    {row.status}
                                  </Badge>
                                </div>
                                <div className="font-semibold leading-snug text-foreground">
                                  {row.title}
                                </div>
                                <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                                  {targets.map((t) => (
                                    <span
                                      key={t.connectionId}
                                      className="inline-flex items-center gap-1 rounded bg-card px-1.5 py-0.5 ring-1 ring-border/60"
                                    >
                                      <PlatformIcon platform={t.platform} className="size-3" />
                                      <span className="max-w-24 truncate">
                                        {t.handle || t.platform}
                                      </span>
                                    </span>
                                  ))}
                                </div>
                                {firstErr && (
                                  <p className="text-[11px] text-[var(--status-err-fg)]">
                                    {firstErr}
                                  </p>
                                )}
                                {row.publishedLinks.length > 0 && (
                                  <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                                    {row.publishedLinks.length === 1 ? (
                                      <a
                                        href={row.publishedLinks[0]?.postUrl}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="inline-flex items-center gap-1 text-[11px] font-medium text-harbor hover:underline"
                                      >
                                        <Link2 className="size-3" />
                                        查看已发布内容
                                        <ExternalLink className="size-2.5" />
                                      </a>
                                    ) : (
                                      row.publishedLinks.map((link) => (
                                        <a
                                          key={link.connectionId}
                                          href={link.postUrl}
                                          target="_blank"
                                          rel="noopener noreferrer"
                                          className="inline-flex items-center gap-1 rounded bg-card px-1.5 py-0.5 text-[11px] font-medium text-harbor ring-1 ring-border/60 hover:underline"
                                        >
                                          <PlatformIcon
                                            platform={link.platform}
                                            className="size-3"
                                          />
                                          <span>{link.handle || link.platform}</span>
                                          <ExternalLink className="size-2.5" />
                                        </a>
                                      ))
                                    )}
                                  </div>
                                )}
                                <div className="flex items-center justify-end gap-1.5 pt-1">
                                  {canSign && row.status === "待审核" && (
                                    <Button
                                      size="sm"
                                      disabled={isBusy}
                                      onClick={() => void handleQuickSign(row.rec)}
                                      className="h-7 bg-beacon px-2.5 text-[11px] text-white hover:bg-beacon/90"
                                    >
                                      {isBusy ? (
                                        <Loader2 className="size-3 animate-spin" />
                                      ) : (
                                        <Check className="size-3" />
                                      )}
                                      通过审核
                                    </Button>
                                  )}
                                  {canSign && row.hasRetryableFailure && (
                                    <Button
                                      size="sm"
                                      variant="outline"
                                      disabled={isBusy}
                                      onClick={() => void handleQuickRetry(row.rec)}
                                      className="h-7 px-2.5 text-[11px]"
                                    >
                                      {isBusy ? (
                                        <Loader2 className="size-3 animate-spin" />
                                      ) : (
                                        <RefreshCw className="size-3" />
                                      )}
                                      重发
                                    </Button>
                                  )}
                                  {canSign && row.hasCancellableSchedule && (
                                    <Button
                                      size="sm"
                                      variant="ghost"
                                      disabled={isBusy}
                                      onClick={() => void handleQuickCancelSchedule(row.rec)}
                                      className="h-7 px-2 text-[11px] text-muted-foreground hover:text-foreground"
                                    >
                                      {isBusy ? (
                                        <Loader2 className="size-3 animate-spin" />
                                      ) : (
                                        <RotateCcw className="size-3" />
                                      )}
                                      撤回
                                    </Button>
                                  )}
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    onClick={() => setDetailId(row.rec.id)}
                                    className="h-7 px-2 text-[11px]"
                                  >
                                    详情
                                    <ExternalLink className="size-3" />
                                  </Button>
                                </div>
                              </div>
                            );
                          })
                        )}
                      </div>

                      {upcoming.length > 0 && (
                        <div className="space-y-2 p-3.5">
                          <div className="text-[11px] font-semibold text-muted-foreground">
                            随后安排
                          </div>
                          {upcoming.map(({ k, item }) => (
                            <button
                              key={item.rec.id}
                              type="button"
                              onClick={() => {
                                setSelDay(k);
                                setCalStatus("");
                              }}
                              className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition-colors hover:bg-muted cursor-pointer"
                            >
                              <span className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">
                                {k.slice(5).replace("-", "/")}
                              </span>
                              <span className="flex-1 truncate font-medium">{item.title}</span>
                              <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                                {item.time}
                              </span>
                            </button>
                          ))}
                        </div>
                      )}

                      <div className="grid grid-cols-4 gap-1 bg-muted/25 px-3 py-2.5 text-center text-[11px]">
                        {(["待审核", "已排", "已发", "失败"] as const).map((st) => (
                          <div key={st}>
                            <div className="font-mono text-sm font-bold tabular-nums">
                              {monthEntries.filter((e) => e.status === st).length}
                            </div>
                            <div className="text-muted-foreground">{st}</div>
                          </div>
                        ))}
                      </div>
                    </aside>
                  </div>
                ) : (
                  /* 3. 列表视图（对齐最新原型：单平台单条内容原子 5 列表） */
                  <div className="overflow-hidden rounded-2xl border border-border/80 bg-card">
                    <div className="overflow-x-auto">
                      <table className="w-full min-w-[700px] table-fixed text-left text-sm">
                        <colgroup>
                          <col />
                          <col className="w-[22%]" />
                          <col className="w-[15%]" />
                          <col className="w-[18%]" />
                          <col className="w-[140px]" />
                        </colgroup>
                        <thead className="border-b border-border/70 bg-muted/35 text-xs text-muted-foreground">
                          <tr>
                            <th className="px-4 py-2.5 font-medium">内容</th>
                            <th className="px-4 py-2.5 font-medium">平台与账号</th>
                            <th className="px-4 py-2.5 font-medium">计划时间</th>
                            <th className="px-4 py-2.5 font-medium">状态</th>
                            <th className="px-4 py-2.5 text-right font-medium">操作</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-border/50">
                          {atomicListRows.length === 0 ? (
                            <tr>
                              <td
                                colSpan={5}
                                className="py-12 text-center text-xs text-muted-foreground"
                              >
                                没有匹配的发布排期
                              </td>
                            </tr>
                          ) : (
                            atomicListRows.map(
                              ({
                                key,
                                row,
                                target,
                                rowDateKey,
                                rowTime,
                                rowStatus,
                                errorHint,
                                postUrl,
                                canCancelThis,
                              }) => {
                                const media = previewMediaOf(row.rec);
                                const isBusy = busyId === row.rec.id;
                                const pillCls = statusChipStyle(rowStatus);
                                const statusText = rowStatus === "待审核" ? "待审批" : rowStatus;
                                return (
                                  <tr key={key} className="transition-colors hover:bg-muted/30">
                                    <td className="px-4 py-2.5">
                                      <button
                                        type="button"
                                        onClick={() => setDetailId(row.rec.id)}
                                        className="flex w-full min-w-0 cursor-pointer items-center gap-3 text-left"
                                      >
                                        <span
                                          className={`relative h-10 w-7 shrink-0 overflow-hidden rounded-md border border-black/5 bg-gradient-to-br ${coverGradientFor(row.rec.id)}`}
                                        >
                                          {media?.kind === "image" ? (
                                            <img
                                              src={media.url}
                                              alt={row.title}
                                              className="size-full object-cover"
                                            />
                                          ) : (
                                            <span className="absolute inset-0 m-auto grid size-4 place-items-center rounded-full bg-black/35 text-white">
                                              {media?.kind === "video" ? (
                                                <Play className="ml-px size-2 fill-current" />
                                              ) : (
                                                <FileText className="size-2.5" />
                                              )}
                                            </span>
                                          )}
                                        </span>
                                        <span className="truncate text-[13.5px] font-medium text-foreground">
                                          {row.title}
                                        </span>
                                      </button>
                                    </td>
                                    <td className="px-4 py-2.5">
                                      <div className="flex min-w-0 items-center gap-2">
                                        <PlatformIcon
                                          platform={target.platform}
                                          className="size-4 shrink-0"
                                        />
                                        <span className="truncate text-[13px] text-foreground/90">
                                          {target.handle || target.platform}
                                        </span>
                                      </div>
                                    </td>
                                    <td className="px-4 py-2.5">
                                      <span className="text-xs tabular-nums text-foreground/85">
                                        {rowDateKey.slice(5).replace("-", "/")} {rowTime}
                                      </span>
                                    </td>
                                    <td className="px-4 py-2.5">
                                      <div className="inline-flex max-w-full items-center gap-1.5">
                                        <span
                                          className={`inline-flex shrink-0 items-center whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium ${pillCls}`}
                                        >
                                          {statusText}
                                        </span>
                                        {errorHint && (
                                          <span
                                            title={errorHint}
                                            className="truncate text-[11px] text-muted-foreground"
                                          >
                                            {errorHint}
                                          </span>
                                        )}
                                      </div>
                                    </td>
                                    <td className="px-4 py-2.5 text-right">
                                      <div className="inline-flex items-center justify-end gap-1">
                                        {canSign && rowStatus === "待审核" ? (
                                          <Button
                                            size="xs"
                                            variant="outline"
                                            disabled={isBusy}
                                            onClick={() => setDetailId(row.rec.id)}
                                          >
                                            审批
                                          </Button>
                                        ) : rowStatus === "失败" ? (
                                          <Button
                                            size="xs"
                                            variant="outline"
                                            className="border-[var(--status-err-fg)]/30 text-[var(--status-err-fg)] hover:bg-[var(--status-err-bg)] hover:text-[var(--status-err-fg)]"
                                            onClick={() => setDetailId(row.rec.id)}
                                          >
                                            处理
                                          </Button>
                                        ) : postUrl ? (
                                          <Button size="xs" variant="outline" asChild>
                                            <a
                                              href={postUrl}
                                              target="_blank"
                                              rel="noopener noreferrer"
                                            >
                                              看原帖
                                              <ExternalLink className="size-3" />
                                            </a>
                                          </Button>
                                        ) : canSign && canCancelThis ? (
                                          <Button
                                            size="xs"
                                            variant="outline"
                                            disabled={isBusy}
                                            onClick={() =>
                                              void handleQuickCancelSchedule(
                                                row.rec,
                                                target.connectionId,
                                              )
                                            }
                                          >
                                            撤回
                                          </Button>
                                        ) : (
                                          <Button
                                            size="xs"
                                            variant="outline"
                                            onClick={() => setDetailId(row.rec.id)}
                                          >
                                            详情
                                          </Button>
                                        )}
                                      </div>
                                    </td>
                                  </tr>
                                );
                              },
                            )
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* 复用对话内同一套签核详情弹窗 */}
      {detailId && (
        <PublishApprovalCard
          key={detailId}
          approvalId={detailId}
          hideSummary
          controlledOpen
          onControlledOpenChange={(next) => {
            if (!next) setDetailId(null);
          }}
          onChange={upsertRecord}
        />
      )}

      {/* 工作台「新建发布」弹窗 */}
      {canSign && (
        <NewPublishDialog
          open={createOpen}
          onOpenChange={setCreateOpen}
          identity={identity}
          workspaceId={workspaceId}
          onSubmitPrompt={onCreatePost}
          onToast={onToast}
        />
      )}
    </CallerContext.Provider>
  );
}
