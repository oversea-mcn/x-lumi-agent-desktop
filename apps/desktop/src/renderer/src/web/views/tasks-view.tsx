import type { EngineKind, SessionRuntimeState } from "@lumi-desktop/shared";
import {
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  BarChart3,
  Bell,
  CalendarCheck2,
  Check,
  ChevronDown,
  ChevronRight,
  Globe,
  Loader2,
  Mail,
  MessageSquare,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  Sparkles,
  TrendingUp,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  type PromptStarterPreset,
  ScheduleFormDialog,
} from "@/components/tasks/schedule-form-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Switch } from "@/components/ui/switch";
import {
  type Caller,
  type DeliveryChannelItem,
  deliveryChannelsApi,
  type Me,
  type TaskDeliveryChannelType,
  type TaskItem,
  type TaskRunItem,
  type TaskSchedule,
  tasksApi,
} from "@/lib/api";
import { formatTaskErrorForUser } from "@/lib/task-error";

interface StarterCard extends PromptStarterPreset {
  icon: typeof Globe;
}

/** 仅作为灵感参考的自然语言示例：点进去后直接填进自由 Prompt 编辑框，任何字和节奏都可以随便改。 */
const PROMPT_STARTERS: readonly StarterCard[] = [
  {
    id: "starter-sync",
    icon: Globe,
    title: "同步国内内容到海外",
    description: "每天从素材库挑未发海外的新片，按各平台规格改写并生成待审核发布卡。",
    prompt:
      "每天从素材库挑还没发过海外的新片，按目标海外账号的风格改写标题和文案，排到粉丝在线高峰时段，生成发布签核卡给我审核。如果没有新素材就安静跳过。",
    schedule: { kind: "cron", expr: "0 8 * * *", timezone: "Asia/Shanghai" },
    scheduleHint: "每天 08:00",
  },
  {
    id: "starter-reply",
    icon: MessageSquare,
    title: "巡检评论与高意向线索",
    description: "每 2 小时检查新评论，识别问价与投诉并整理回复草稿，没新动态就安静跳过。",
    prompt:
      "每 2 小时检查所有已绑定海外账号的新评论，重点筛选问价、产品咨询和售后反馈，结合品牌知识库起草回复建议给我确认；如果没有需要处理的新评论，保持安静跳过。",
    schedule: { kind: "interval", everySec: 7200 },
    scheduleHint: "每 2 小时",
  },
  {
    id: "starter-topic",
    icon: Sparkles,
    title: "海外爆款与下周选题",
    description: "每周一拆解对标账号和近期爆款，整理下周可直接拍的选题和开头钩子。",
    prompt:
      "每周一整理一次行业近期爆款与对标账号表现，结合我们产品的核心卖点，输出下周 8 个短视频选题、前 3 秒钩子和重点画面建议。",
    schedule: { kind: "cron", expr: "0 9 * * 1", timezone: "Asia/Shanghai" },
    scheduleHint: "每周一 09:00",
  },
  {
    id: "starter-ads",
    icon: TrendingUp,
    title: "广告投放异常日检",
    description: "工作日早上检查广告组花费与回报，跑偏或空耗超标时第一时间提醒。",
    prompt:
      "每个工作日早上检查已绑定的 Meta 和 TikTok 广告组，重点排查高消耗低转化或异常掉量的计划，给出具体调整建议；如果一切正常就安静跳过。动预算前必须先等我确认。",
    schedule: { kind: "cron", expr: "30 9 * * 1-5", timezone: "Asia/Shanghai" },
    scheduleHint: "工作日 09:30",
  },
  {
    id: "starter-report",
    icon: BarChart3,
    title: "每周一运营复盘周报",
    description: "每周一汇总上周播放、涨粉、评论互动与广告表现，一页发给你。",
    prompt:
      "每周一早上汇总上周所有海外账号的播放、互动、粉丝增长与投放表现，挑出表现最好的 2 条和不及预期的 2 条拆解原因，整理成一页简洁周报发给我。",
    schedule: { kind: "cron", expr: "0 9 * * 1", timezone: "Asia/Shanghai" },
    scheduleHint: "每周一 09:00",
  },
  {
    id: "starter-check",
    icon: ShieldCheck,
    title: "发布前合规与排期巡检",
    description: "每天下午核对待发内容规格、音乐版权与违禁词，有问题提前标出。",
    prompt:
      "每天下午核对次日计划发布的内容草稿，对照各平台发布规则检查画幅尺寸、时长、敏感词和链接合规性，有风险提前标出来；没待发内容或全部正常就安静跳过。",
    schedule: { kind: "cron", expr: "0 18 * * *", timezone: "Asia/Shanghai" },
    scheduleHint: "每天 18:00",
  },
];

const WEEKDAY_ORDER = [1, 2, 3, 4, 5, 6, 0] as const;
const NUM_TO_SHORT_DAY: Record<number, string> = {
  0: "日",
  1: "一",
  2: "二",
  3: "三",
  4: "四",
  5: "五",
  6: "六",
  7: "日",
};

function parseSimpleIntSet(field: string, min: number, max: number, map7 = false): number[] | null {
  const out = new Set<number>();
  for (const part of field.split(",")) {
    const t = part.trim();
    if (!t || t.includes("/")) return null;
    if (t.includes("-")) {
      const [aStr, bStr, extra] = t.split("-");
      if (extra !== undefined) return null;
      const a = Number(aStr);
      const b = Number(bStr);
      if (!Number.isInteger(a) || !Number.isInteger(b) || a < min || b > max || a > b) return null;
      for (let v = a; v <= b; v++) out.add(map7 && v === 7 ? 0 : v);
    } else {
      const v = Number(t);
      if (!Number.isInteger(v) || v < min || v > max) return null;
      out.add(map7 && v === 7 ? 0 : v);
    }
  }
  return out.size > 0 ? [...out] : null;
}

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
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
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  if (
    d.getFullYear() === tomorrow.getFullYear() &&
    d.getMonth() === tomorrow.getMonth() &&
    d.getDate() === tomorrow.getDate()
  ) {
    return `明天 ${hm}`;
  }
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (
    d.getFullYear() === yesterday.getFullYear() &&
    d.getMonth() === yesterday.getMonth() &&
    d.getDate() === yesterday.getDate()
  ) {
    return `昨天 ${hm}`;
  }
  return `${p2(d.getMonth() + 1)}/${p2(d.getDate())} ${hm}`;
}

function monthLabelOf(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "更早";
  return `${d.getFullYear()}年${d.getMonth() + 1}月`;
}

function formatDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || ms < 0) return "";
  if (ms < 1000) return "<1 秒";
  const sec = Math.round(ms / 1000);
  if (sec < 60) return `${sec} 秒`;
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  return rem > 0 ? `${min} 分 ${rem} 秒` : `${min} 分钟`;
}

function formatScheduleText(schedule: TaskSchedule | null | undefined): string {
  if (!schedule) return "单次执行";
  if (schedule.label?.trim()) return schedule.label.trim();
  if (schedule.kind === "once") return `单次 ${formatDateTime(schedule.runAt)}`;
  if (schedule.kind === "interval") {
    const sec = schedule.everySec;
    if (sec % 86400 === 0) return `每 ${sec / 86400} 天`;
    if (sec % 3600 === 0) return `每 ${sec / 3600} 小时`;
    return `每 ${Math.max(1, Math.round(sec / 60))} 分钟`;
  }
  const parts = schedule.expr.trim().split(/\s+/);
  if (parts.length === 5) {
    const [m, h, dom, mon, dow] = parts as [string, string, string, string, string];
    const mNum = Number(m);
    const hNum = Number(h);
    const p2 = (n: number) => String(n).padStart(2, "0");
    if (Number.isInteger(mNum) && Number.isInteger(hNum) && mon === "*") {
      const hm = `${p2(hNum)}:${p2(mNum)}`;
      if (dom === "*") {
        if (dow === "*") return `每天 ${hm}`;
        const days = parseSimpleIntSet(dow, 0, 7, true);
        if (days) {
          const ordered = WEEKDAY_ORDER.filter((d) => days.includes(d));
          if (ordered.length === 7) return `每天 ${hm}`;
          if (ordered.length === 5 && ordered.every((d, i) => d === i + 1)) return `工作日 ${hm}`;
          if (ordered.length === 2 && ordered[0] === 6 && ordered[1] === 0) return `周末 ${hm}`;
          return `每周${ordered.map((d) => NUM_TO_SHORT_DAY[d]).join("、")} ${hm}`;
        }
      }
      if (dow === "*" && dom !== "*") {
        const mdays = parseSimpleIntSet(dom, 1, 31);
        if (mdays && mdays.length <= 8) {
          return `每月 ${mdays.sort((a, b) => a - b).join("、")} 日 ${hm}`;
        }
      }
    }
  }
  return `自定义 (${schedule.expr.trim()})`;
}

function isTaskToggleable(status: TaskItem["status"]): boolean {
  return status === "pending" || status === "waiting" || status === "paused";
}

function isTaskEnabled(task: TaskItem): boolean {
  return task.status === "pending" || task.status === "running" || task.status === "waiting";
}

function taskSummaryLine(task: TaskItem): string {
  if (task.status === "failed" && task.error) {
    return formatTaskErrorForUser(task.error, "failed");
  }
  if (task.checkpoint?.summary) {
    return task.checkpoint.summary;
  }
  if (task.spec.kind === "agent") {
    return task.spec.prompt.replace(/\s+/g, " ").trim();
  }
  const lastEntry = task.note.entries.at(-1);
  return lastEntry?.message ?? "已按配置就绪，等待触发";
}

function deliveryChannelLabels(task: TaskItem): string[] {
  const mode = task.deliveryPolicy?.mode ?? "action_needed";
  if (mode === "never") return [];
  const channels = task.deliveryPolicy?.channels ?? ["in_app"];
  const map: Record<TaskDeliveryChannelType, string> = {
    in_app: "站内通知",
    email: "邮件",
    feishu_webhook: "飞书群",
  };
  return channels.map((c) => map[c]);
}

function statusDotClass(task: TaskItem): string {
  if (task.status === "failed") return "bg-[var(--status-err-fg)]";
  if (task.status === "running") return "bg-[var(--status-lumi-fg)] animate-pulse";
  if (task.status === "paused") return "bg-muted-foreground/35";
  if (task.status === "pending" || task.status === "waiting") return "bg-[var(--status-ok-fg)]";
  return "bg-muted-foreground/35";
}

function runDotClass(run: TaskRunItem): string {
  if (run.status === "failed") return "bg-[var(--status-err-fg)]";
  if (run.status === "running" || run.status === "waiting") {
    return "bg-[var(--status-lumi-fg)] animate-pulse";
  }
  if (run.status === "skipped" || run.status === "canceled") return "bg-muted-foreground/35";
  return "bg-[var(--status-ok-fg)]";
}

function triggerLabel(source: TaskRunItem["triggerSource"]): string {
  switch (source) {
    case "cron":
      return "定时触发";
    case "manual":
      return "手动运行";
    case "retry":
      return "重新运行";
    case "event":
      return "事件触发";
  }
}

const TASK_ENGINE_LABELS: Record<string, string> = {
  pi: "Lumi 内置",
  "acp-claude": "Claude Code",
  "acp-codex": "Codex",
  "acp-antigravity": "Antigravity",
  "acp-gemini": "Gemini CLI",
};

export function TasksView({
  identity,
  role,
  userEmail,
  workspaceId,
  defaultRuntime,
  availableEngines,
  runtimeCatalogs,
  onOpenConversation,
  onStartChat: _onStartChat,
  onOpenNotificationSettings,
  onConversationsChanged,
  onToast,
}: {
  identity: Caller;
  role: Me["role"];
  userEmail?: string | null;
  workspaceId: string | null;
  defaultRuntime?: { engineKind: EngineKind; modelId: string | null };
  availableEngines?: Partial<Record<EngineKind, boolean>>;
  runtimeCatalogs?: Partial<Record<EngineKind, SessionRuntimeState>>;
  onOpenConversation: (conversationId: string, fallbackTitle: string) => void;
  onStartChat?: (prompt: string) => void;
  onOpenNotificationSettings?: () => void;
  onConversationsChanged?: () => void | Promise<void>;
  onToast?: (msg: string) => void;
}) {
  const canWrite = role !== "viewer";
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [feishuChannels, setFeishuChannels] = useState<DeliveryChannelItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  const [quickChatText, setQuickChatText] = useState("");
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [showArchived, setShowArchived] = useState(false);

  // 弹窗状态
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingTask, setEditingTask] = useState<TaskItem | null>(null);
  const [starterPreset, setStarterPreset] = useState<PromptStarterPreset | null>(null);

  const loadAll = useCallback(async () => {
    if (!workspaceId) {
      setTasks([]);
      setLoading(false);
      return;
    }
    try {
      const [taskList, channels] = await Promise.all([
        tasksApi.list(identity, workspaceId, {
          parentId: "root",
          limit: 200,
        }),
        deliveryChannelsApi.list(identity, workspaceId).catch(() => [] as DeliveryChannelItem[]),
      ]);
      setTasks(taskList);
      setFeishuChannels(channels);
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : "加载定时任务失败");
    } finally {
      setLoading(false);
    }
  }, [identity, workspaceId, onToast]);

  useEffect(() => {
    setLoading(true);
    setSelectedTaskId(null);
    void loadAll();
  }, [loadAll]);

  // 有任务处于 running 时轻量轮询刷新
  const hasRunning = useMemo(
    () => tasks.some((t) => t.status === "running" || typeof t.note.state.activeRunId === "string"),
    [tasks],
  );
  useEffect(() => {
    if (!workspaceId) return;
    const ms = hasRunning ? 5_000 : 25_000;
    const timer = window.setInterval(() => {
      void loadAll();
    }, ms);
    return () => window.clearInterval(timer);
  }, [workspaceId, hasRunning, loadAll]);

  const handleToggle = async (task: TaskItem) => {
    if (!canWrite || !isTaskToggleable(task.status)) return;
    try {
      const updated =
        task.status === "paused"
          ? await tasksApi.resume(identity, task.id)
          : await tasksApi.pause(identity, task.id);
      setTasks((prev) => prev.map((t) => (t.id === task.id ? updated : t)));
      onToast?.(
        updated.status === "paused" ? `已暂停「${task.title}」` : `已恢复「${task.title}」`,
      );
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : "切换任务状态失败");
    }
  };

  const handleRunNow = async (task: TaskItem) => {
    if (!canWrite) return;
    try {
      const res = await tasksApi.runNow(identity, task.id);
      if (res.task) {
        const nextTask = res.task;
        setTasks((prev) => prev.map((t) => (t.id === task.id ? nextTask : t)));
      }
      if (res.executed) {
        onToast?.(`已开始运行「${task.title}」`);
        void onConversationsChanged?.();
      } else if (res.reason === "overlap_skipped") {
        onToast?.("上一轮还在运行中，请稍候");
      } else if (res.reason === "locked") {
        onToast?.("任务正在执行中");
      } else {
        onToast?.("当前状态不能立即运行");
      }
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : "立即运行失败");
    }
  };

  const openCreate = (preset: PromptStarterPreset | null = null) => {
    setEditingTask(null);
    setStarterPreset(preset);
    setDialogOpen(true);
  };

  const openEdit = (task: TaskItem) => {
    setStarterPreset(null);
    setEditingTask(task);
    setDialogOpen(true);
  };

  const handleQuickChatSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = quickChatText.trim();
    if (!trimmed || !workspaceId) return;
    try {
      const preview = await tasksApi.previewSchedule(identity, {
        scheduleText: trimmed,
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Shanghai",
        count: 1,
      });
      if (preview.schedule) {
        const created = await tasksApi.create(identity, workspaceId, {
          title: trimmed.slice(0, 32),
          prompt: trimmed,
          schedule: preview.schedule,
          sessionMode: "isolated",
          deliveryPolicy: { mode: "always", channels: ["in_app"] },
        });
        setQuickChatText("");
        setTasks((prev) => [created, ...prev]);
        onToast?.(
          `已创建本地定时任务「${created.title}」（${preview.label ?? formatScheduleText(preview.schedule)}）`,
        );
        return;
      }
    } catch {
      // 解析失败时打开预填弹窗让用户自选周期
    }
    setQuickChatText("");
    openCreate({
      id: "custom",
      title: trimmed.slice(0, 32),
      description: "",
      prompt: trimmed,
      schedule: { kind: "cron", expr: "0 9 * * *", timezone: "Asia/Shanghai" },
      scheduleHint: "每天 09:00",
    });
  };

  const q = query.trim().toLowerCase();
  const filteredTasks = useMemo(() => {
    if (!q) return tasks;
    return tasks.filter((t) => {
      const freq = formatScheduleText(t.schedule).toLowerCase();
      const summary = taskSummaryLine(t).toLowerCase();
      return t.title.toLowerCase().includes(q) || freq.includes(q) || summary.includes(q);
    });
  }, [tasks, q]);

  const primaryTasks = useMemo(
    () => filteredTasks.filter((t) => t.status !== "completed" && t.status !== "canceled"),
    [filteredTasks],
  );
  const archivedTasks = useMemo(
    () => filteredTasks.filter((t) => t.status === "completed" || t.status === "canceled"),
    [filteredTasks],
  );

  const selectedTask = selectedTaskId ? (tasks.find((t) => t.id === selectedTaskId) ?? null) : null;

  if (!workspaceId) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
        请先选择或创建一个品牌空间
      </div>
    );
  }

  const isWinOverlay =
    typeof window !== "undefined" &&
    (window as { lumiDesktop?: { platform?: string } }).lumiDesktop?.platform === "win32";

  return (
    <>
      {selectedTask ? (
        <TaskDetailView
          identity={identity}
          canWrite={canWrite}
          task={selectedTask}
          tasks={tasks}
          onBack={() => setSelectedTaskId(null)}
          onSwitchTask={(id) => setSelectedTaskId(id)}
          onOpenConversation={onOpenConversation}
          onRunNow={() => void handleRunNow(selectedTask)}
          onEdit={() => openEdit(selectedTask)}
          onToggle={() => void handleToggle(selectedTask)}
          onReloadTasks={loadAll}
          onToast={onToast}
        />
      ) : (
        <div className="h-full overflow-y-auto px-7 py-5 [scrollbar-gutter:stable]">
          <div className="mx-auto flex w-full max-w-[1280px] flex-col gap-5">
            {/* 顶栏（Windows 留出右上角系统窗口控制按钮边距） */}
            <div
              className={`titlebar-drag flex min-h-11 flex-wrap items-center justify-between gap-3 border-b border-border/80 pb-2.5 ${
                isWinOverlay ? "pr-[148px]" : ""
              }`}
            >
              <div className="titlebar-no-drag flex items-center gap-2">
                <h1 className="text-[20px] font-semibold tracking-tight text-foreground">
                  定时任务
                </h1>
                <Badge variant="muted" className="text-[11px] font-normal">
                  本地调度
                </Badge>
              </div>
              <div className="titlebar-no-drag flex items-center gap-2">
                {tasks.length > 0 && (
                  <label className="relative flex items-center">
                    <Search className="pointer-events-none absolute left-3 size-3.5 text-muted-foreground" />
                    <input
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      placeholder="搜索任务"
                      className="h-8 w-44 rounded-full border border-border bg-card pl-8 pr-3 text-xs text-foreground outline-none transition-colors placeholder:text-muted-foreground focus:border-foreground/30"
                    />
                  </label>
                )}
                <Button
                  size="sm"
                  variant="ghost"
                  className="size-8 rounded-full p-0 text-muted-foreground"
                  aria-label="刷新任务列表"
                  onClick={() => void loadAll()}
                >
                  <RefreshCw className={`size-3.5 ${loading ? "animate-spin" : ""}`} />
                </Button>
                {canWrite && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="rounded-full px-3.5"
                    onClick={() => openCreate(null)}
                  >
                    <Plus className="size-3.5" /> 新建
                  </Button>
                )}
              </div>
            </div>

            {loading && tasks.length === 0 ? (
              <div className="flex items-center justify-center py-20 text-xs text-muted-foreground">
                <Loader2 className="mr-2 size-4 animate-spin" /> 加载定时任务…
              </div>
            ) : tasks.length === 0 ? (
              /* 空状态：快捷输入 + 常用示例 */
              <div className="mx-auto flex w-full max-w-[700px] flex-col items-center py-8">
                <div className="flex flex-col items-center text-center">
                  <CalendarCheck2 className="size-8 stroke-[1.6] text-muted-foreground" />
                  <h2 className="mt-3 text-base font-semibold text-foreground">创建定时任务</h2>
                  <p className="mt-1 text-xs text-muted-foreground">
                    按设定周期自动执行，每次开启独立会话，完成后按需通知。
                  </p>
                </div>

                {canWrite && (
                  <form
                    onSubmit={handleQuickChatSubmit}
                    className="mt-6 w-full rounded-2xl border border-border/80 bg-card p-2 shadow-xs focus-within:border-foreground/30 focus-within:ring-1 focus-within:ring-ring"
                  >
                    <div className="flex items-center gap-2 pl-2.5">
                      <Sparkles className="size-4 shrink-0 text-[var(--status-lumi-fg)]" />
                      <input
                        value={quickChatText}
                        onChange={(e) => setQuickChatText(e.target.value)}
                        placeholder="输入任务内容与时间，例如：每周一三五 09:00 检查评论，有询盘发飞书群"
                        className="h-9 min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
                      />
                      <Button
                        type="submit"
                        size="sm"
                        disabled={!quickChatText.trim()}
                        className="h-8 shrink-0 rounded-full px-3.5"
                      >
                        创建 <ArrowUp className="size-3.5" />
                      </Button>
                    </div>
                  </form>
                )}

                {canWrite && (
                  <div className="mt-3 flex items-center gap-1.5 text-xs text-muted-foreground">
                    <span>或</span>
                    <button
                      type="button"
                      onClick={() => openCreate(null)}
                      className="cursor-pointer font-medium text-foreground underline-offset-2 hover:underline"
                    >
                      自定义周期与通知 →
                    </button>
                  </div>
                )}

                <div className="mt-8 w-full">
                  <div className="mb-2.5 px-1 text-xs font-medium text-muted-foreground">
                    常用示例
                  </div>
                  <div className="grid w-full gap-3 sm:grid-cols-2">
                    {PROMPT_STARTERS.map((starter) => {
                      const Icon = starter.icon;
                      return (
                        <button
                          key={starter.id}
                          type="button"
                          disabled={!canWrite}
                          onClick={() => openCreate(starter)}
                          className="group flex cursor-pointer items-start gap-3.5 rounded-2xl border border-dashed border-border bg-card/50 px-4 py-3.5 text-left transition-colors hover:border-foreground/30 hover:bg-card disabled:cursor-not-allowed disabled:opacity-60"
                        >
                          <span className="mt-0.5 grid size-7 shrink-0 place-items-center rounded-lg bg-muted/70 text-muted-foreground transition-colors group-hover:bg-muted group-hover:text-foreground">
                            <Icon className="size-4" />
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-[13.5px] font-medium text-foreground">
                                {starter.title}
                              </span>
                              <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">
                                {starter.scheduleHint}
                              </span>
                            </div>
                            <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                              {starter.description}
                            </p>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            ) : (
              <div className="space-y-4">
                {/* 快捷对话创建栏 */}
                {canWrite && (
                  <form
                    onSubmit={handleQuickChatSubmit}
                    className="flex items-center gap-2 rounded-2xl border border-border/80 bg-card/80 px-3.5 py-2 focus-within:border-foreground/30 focus-within:bg-card"
                  >
                    <Sparkles className="size-4 shrink-0 text-[var(--status-lumi-fg)]" />
                    <input
                      value={quickChatText}
                      onChange={(e) => setQuickChatText(e.target.value)}
                      placeholder="输入任务内容与时间，回车创建…"
                      className="h-7 min-w-0 flex-1 bg-transparent text-[13px] text-foreground outline-none placeholder:text-muted-foreground"
                    />
                    <Button
                      type="submit"
                      size="sm"
                      variant={quickChatText.trim() ? "default" : "secondary"}
                      disabled={!quickChatText.trim()}
                      className="h-7 shrink-0 rounded-full px-3 text-xs"
                    >
                      创建 <ArrowUp className="size-3" />
                    </Button>
                  </form>
                )}

                {/* 活跃/暂停/异常主列表 */}
                <div className="overflow-hidden rounded-2xl border border-border/80 bg-card divide-y divide-border/60">
                  {primaryTasks.length === 0 ? (
                    <div className="py-12 text-center text-xs text-muted-foreground">
                      {q ? "没有找到匹配的定时任务" : "当前没有进行中的定时任务"}
                    </div>
                  ) : (
                    primaryTasks.map((t) => {
                      const isErr = t.status === "failed";
                      const isOn = isTaskEnabled(t);
                      const isPaused = t.status === "paused";
                      const isRunning =
                        t.status === "running" || typeof t.note.state.activeRunId === "string";
                      const channels = deliveryChannelLabels(t);
                      return (
                        <div
                          key={t.id}
                          className="group flex flex-col items-stretch gap-2 px-5 py-3.5 transition-colors hover:bg-muted/40 sm:flex-row sm:items-center sm:gap-4"
                        >
                          <button
                            type="button"
                            onClick={() => setSelectedTaskId(t.id)}
                            className="grid min-w-0 flex-1 cursor-pointer grid-cols-1 items-center gap-2 text-left sm:grid-cols-[minmax(0,1fr)_168px] sm:gap-4"
                          >
                            <div className="flex min-w-0 items-start gap-3">
                              <span
                                className={`mt-2 size-2 shrink-0 rounded-full ${statusDotClass(t)}`}
                              />
                              <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span
                                    className={`text-sm font-semibold ${
                                      isPaused ? "text-muted-foreground" : "text-foreground"
                                    }`}
                                  >
                                    {t.title}
                                  </span>
                                  {isRunning && <Badge variant="lumi">执行中</Badge>}
                                  {isErr && <Badge variant="err">运行异常</Badge>}
                                  {isPaused && <Badge variant="outline">已暂停</Badge>}
                                  {t.lastRunStatus === "skipped" && !isRunning && !isErr && (
                                    <Badge variant="secondary">上轮无新内容</Badge>
                                  )}
                                </div>
                                <p
                                  className={`mt-0.5 truncate text-[12.5px] ${
                                    isErr ? "text-[var(--status-err-fg)]" : "text-muted-foreground"
                                  }`}
                                >
                                  {taskSummaryLine(t)}
                                </p>
                                {channels.length > 0 && (
                                  <div className="mt-1 flex items-center gap-1.5 text-[11px] text-muted-foreground/80">
                                    <span>通知：{channels.join(" · ")}</span>
                                  </div>
                                )}
                              </div>
                            </div>

                            <div className="pl-5 sm:pl-0">
                              <div
                                className={`text-[12.5px] font-medium tabular-nums ${
                                  isOn ? "text-foreground/90" : "text-muted-foreground"
                                }`}
                              >
                                {formatScheduleText(t.schedule)}
                              </div>
                              <div className="mt-0.5 text-[11.5px] tabular-nums text-muted-foreground">
                                {isRunning
                                  ? "正在运行…"
                                  : isOn && t.nextRunAt
                                    ? `下次 ${formatDateTime(t.nextRunAt)}`
                                    : isPaused
                                      ? "已暂停"
                                      : isErr
                                        ? "需要处理"
                                        : "等待触发"}
                              </div>
                            </div>
                          </button>

                          <div className="flex w-full shrink-0 items-center justify-end gap-1.5 sm:w-[132px]">
                            {canWrite && (
                              <>
                                <div className="flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                                  {t.status !== "paused" && !isErr && (
                                    <button
                                      type="button"
                                      onClick={() => void handleRunNow(t)}
                                      title="立即运行"
                                      aria-label={`立即运行 ${t.title}`}
                                      className="grid size-7 cursor-pointer place-items-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                                    >
                                      <Play className="size-3.5" />
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => openEdit(t)}
                                    title="编辑任务"
                                    aria-label={`编辑 ${t.title}`}
                                    className="grid size-7 cursor-pointer place-items-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                                  >
                                    <Pencil className="size-3.5" />
                                  </button>
                                </div>
                                {isTaskToggleable(t.status) && (
                                  <div className="pl-1">
                                    <Switch
                                      checked={t.status !== "paused"}
                                      onCheckedChange={() => void handleToggle(t)}
                                      aria-label={`开关 ${t.title}`}
                                    />
                                  </div>
                                )}
                              </>
                            )}
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>

                {/* 已完成 / 已停止的可折叠归档区 */}
                {archivedTasks.length > 0 && (
                  <div className="space-y-2">
                    <button
                      type="button"
                      onClick={() => setShowArchived((v) => !v)}
                      className="inline-flex cursor-pointer items-center gap-1.5 px-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
                    >
                      <ChevronRight
                        className={`size-3.5 transition-transform ${showArchived ? "rotate-90" : ""}`}
                      />
                      <span>已结束的任务（{archivedTasks.length}）</span>
                    </button>
                    {showArchived && (
                      <div className="overflow-hidden rounded-2xl border border-border/70 bg-card/70 divide-y divide-border/50">
                        {archivedTasks.map((t) => (
                          <button
                            key={t.id}
                            type="button"
                            onClick={() => setSelectedTaskId(t.id)}
                            className="flex w-full cursor-pointer items-center justify-between gap-4 px-5 py-3 text-left transition-colors hover:bg-muted/40"
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-2">
                                <span className="truncate text-sm font-medium text-muted-foreground">
                                  {t.title}
                                </span>
                                <Badge variant={t.status === "completed" ? "ok" : "muted"}>
                                  {t.status === "completed" ? "已完成" : "已停止"}
                                </Badge>
                              </div>
                              <p className="mt-0.5 truncate text-xs text-muted-foreground/80">
                                {taskSummaryLine(t)}
                              </p>
                            </div>
                            <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                              {formatDateTime(t.finishedAt ?? t.updatedAt)}
                            </span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {dialogOpen && (
        <ScheduleFormDialog
          identity={identity}
          workspaceId={workspaceId}
          userEmail={userEmail}
          feishuChannels={feishuChannels}
          defaultRuntime={defaultRuntime}
          availableEngines={availableEngines}
          runtimeCatalogs={runtimeCatalogs}
          editingTask={editingTask}
          preset={starterPreset}
          onOpenNotificationSettings={onOpenNotificationSettings}
          onClose={() => setDialogOpen(false)}
          onSaved={async (saved) => {
            setDialogOpen(false);
            await loadAll();
            if (selectedTaskId === saved.id) setSelectedTaskId(saved.id);
          }}
          onCanceled={async () => {
            setDialogOpen(false);
            setSelectedTaskId(null);
            await loadAll();
          }}
          onToast={onToast}
        />
      )}
    </>
  );
}

/** 高屏效全宽任务详情与历史运行记录视图（对齐原型 TaskDetailView） */
function TaskDetailView({
  identity,
  canWrite,
  task,
  tasks,
  onBack,
  onSwitchTask,
  onOpenConversation,
  onRunNow,
  onEdit,
  onToggle,
  onReloadTasks,
  onToast,
}: {
  identity: Caller;
  canWrite: boolean;
  task: TaskItem;
  tasks: TaskItem[];
  onBack: () => void;
  onSwitchTask: (id: string) => void;
  onOpenConversation: (conversationId: string, fallbackTitle: string) => void;
  onRunNow: () => void;
  onEdit: () => void;
  onToggle: () => void;
  onReloadTasks: () => Promise<void>;
  onToast?: (msg: string) => void;
}) {
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [showPrompt, setShowPrompt] = useState(false);
  const [runs, setRuns] = useState<TaskRunItem[]>([]);
  const [loadingRuns, setLoadingRuns] = useState(true);
  const [historyFilter, setHistoryFilter] = useState<"all" | "approval" | "abnormal">("all");
  const [inspectingRun, setInspectingRun] = useState<TaskRunItem | null>(null);
  const [retryingRunId, setRetryingRunId] = useState<string | null>(null);

  const loadRuns = useCallback(async () => {
    try {
      const list = await tasksApi.listRuns(identity, task.id, 60);
      setRuns(list);
    } catch {
      /* ignore transient */
    } finally {
      setLoadingRuns(false);
    }
  }, [identity, task.id]);

  useEffect(() => {
    setShowPrompt(false);
    setHistoryFilter("all");
    setInspectingRun(null);
    setLoadingRuns(true);
    void Promise.all([loadRuns(), onReloadTasks()]);
  }, [loadRuns, onReloadTasks]);

  // 任务执行中时同步轮询 Run 列表
  const latestRunInFlight =
    runs[0] !== undefined && (runs[0].status === "running" || runs[0].status === "waiting");
  const isRunning =
    latestRunInFlight ||
    (!runs[0] && (task.status === "running" || typeof task.note.state.activeRunId === "string"));
  useEffect(() => {
    if (!isRunning) return;
    const timer = window.setInterval(() => {
      void loadRuns();
    }, 5_000);
    return () => window.clearInterval(timer);
  }, [isRunning, loadRuns]);

  const handleRetryRun = async (run: TaskRunItem) => {
    if (!canWrite || retryingRunId) return;
    setRetryingRunId(run.id);
    try {
      const res = await tasksApi.retryRun(identity, run.id);
      if (res.executed) {
        onToast?.("已重新发起一次运行");
        setInspectingRun(null);
        await Promise.all([loadRuns(), onReloadTasks()]);
      } else {
        onToast?.("当前已有运行在进行中，请稍候");
      }
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : "重新运行失败");
    } finally {
      setRetryingRunId(null);
    }
  };

  const isOn = isTaskEnabled(task);
  const isErr = task.status === "failed";
  const latestRun = runs[0] ?? null;
  const historyRuns = runs.slice(1);
  const channels = deliveryChannelLabels(task);
  const isIsolated = (task.sessionMode ?? "thread") === "isolated";

  const latestApprovalCount = Array.isArray(latestRun?.artifacts?.approvalIds)
    ? latestRun.artifacts.approvalIds.length
    : 0;

  const filteredHistory = useMemo(() => {
    return historyRuns.filter((r) => {
      const approvals = Array.isArray(r.artifacts?.approvalIds)
        ? r.artifacts.approvalIds.length
        : 0;
      if (historyFilter === "approval") return approvals > 0;
      if (historyFilter === "abnormal") return r.status === "failed" || r.status === "skipped";
      return true;
    });
  }, [historyRuns, historyFilter]);

  const groupedHistory = useMemo(() => {
    const groups: Array<{ month: string; items: TaskRunItem[] }> = [];
    for (const run of filteredHistory) {
      const month = monthLabelOf(run.startedAt);
      const existing = groups.find((g) => g.month === month);
      if (existing) existing.items.push(run);
      else groups.push({ month, items: [run] });
    }
    return groups;
  }, [filteredHistory]);

  const primaryConversationId =
    latestRun?.conversationId ??
    task.conversationId ??
    (typeof task.note.state.taskConversationId === "string"
      ? task.note.state.taskConversationId
      : null);

  const isWinDetailOverlay =
    typeof window !== "undefined" &&
    (window as { lumiDesktop?: { platform?: string } }).lumiDesktop?.platform === "win32";

  return (
    <div className="h-full overflow-y-auto px-7 py-5 [scrollbar-gutter:stable]">
      <div className="mx-auto flex w-full max-w-[1280px] flex-col gap-4">
        {/* 顶部面包屑 + 快捷切换任务 + 操作栏 */}
        <div
          className={`titlebar-drag flex min-h-11 flex-wrap items-center justify-between gap-3 border-b border-border/80 pb-2.5 ${
            isWinDetailOverlay ? "pr-[148px]" : ""
          }`}
        >
          <div className="titlebar-no-drag flex items-center gap-2.5">
            <button
              type="button"
              onClick={onBack}
              className="inline-flex cursor-pointer items-center gap-1.5 text-[13px] font-medium text-muted-foreground transition-colors hover:text-foreground"
            >
              <ArrowLeft className="size-3.5" />
              定时任务
            </button>
            <span className="text-border">/</span>
            <Popover open={switcherOpen} onOpenChange={setSwitcherOpen}>
              <PopoverTrigger asChild>
                <button
                  type="button"
                  className="inline-flex cursor-pointer items-center gap-2 rounded-full border border-border/80 bg-card px-3 py-1 text-[13.5px] font-semibold text-foreground shadow-2xs transition-colors hover:border-foreground/25 hover:bg-muted/40"
                >
                  <span className={`size-2 shrink-0 rounded-full ${statusDotClass(task)}`} />
                  <span>{task.title}</span>
                  <ChevronDown className="size-3.5 text-muted-foreground" />
                </button>
              </PopoverTrigger>
              <PopoverContent align="start" className="w-64 p-1.5">
                <div className="px-2 py-1 text-[11px] font-medium text-muted-foreground">
                  切换定时任务
                </div>
                <div className="mt-0.5 flex max-h-72 flex-col gap-0.5 overflow-y-auto">
                  {tasks.map((t) => {
                    const active = t.id === task.id;
                    return (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => {
                          onSwitchTask(t.id);
                          setSwitcherOpen(false);
                        }}
                        className={`flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] transition-colors ${
                          active
                            ? "bg-muted font-medium text-foreground"
                            : "text-foreground/85 hover:bg-muted/60"
                        }`}
                      >
                        <span className={`size-2 shrink-0 rounded-full ${statusDotClass(t)}`} />
                        <span className="min-w-0 flex-1 truncate">{t.title}</span>
                        {active && <Check className="size-3.5 shrink-0 text-foreground" />}
                      </button>
                    );
                  })}
                </div>
              </PopoverContent>
            </Popover>
          </div>

          {canWrite && (
            <div className="titlebar-no-drag flex items-center gap-2">
              {task.status !== "paused" &&
                task.status !== "completed" &&
                task.status !== "canceled" && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-8 rounded-full px-3 text-xs"
                    onClick={onRunNow}
                  >
                    <Play className="size-3" /> 立即运行
                  </Button>
                )}
              {task.status !== "completed" && task.status !== "canceled" && (
                <Button
                  size="sm"
                  variant="outline"
                  className="h-8 rounded-full px-3 text-xs"
                  onClick={onEdit}
                >
                  编辑
                </Button>
              )}
              {isTaskToggleable(task.status) && (
                <div className="pl-1">
                  <Switch
                    checked={task.status !== "paused"}
                    onCheckedChange={onToggle}
                    aria-label={`开关 ${task.title}`}
                  />
                </div>
              )}
            </div>
          )}
        </div>

        {/* 紧凑单行元信息条 + 折叠完整指令与接力摘要 */}
        <div className="rounded-xl border border-border/80 bg-card px-4 py-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-2 text-[12.5px]">
              <span className="font-semibold tabular-nums text-foreground">
                {formatScheduleText(task.schedule)}
              </span>
              <span className="tabular-nums text-muted-foreground">
                {isRunning
                  ? "正在运行"
                  : isOn && task.nextRunAt
                    ? `下次 ${formatDateTime(task.nextRunAt)}`
                    : isErr
                      ? "运行异常已停"
                      : task.status === "paused"
                        ? "已暂停"
                        : "已结束"}
              </span>
              <span className="mx-0.5 h-3.5 w-px bg-border" />
              <span className="inline-flex items-center rounded-md bg-muted/70 px-2 py-0.5 text-[11.5px] font-medium text-foreground/80">
                {task.engineKind
                  ? (TASK_ENGINE_LABELS[task.engineKind] ?? task.engineKind)
                  : "默认运行时"}
              </span>
              <span className="inline-flex items-center rounded-md bg-muted/70 px-2 py-0.5 text-[11.5px] font-medium text-foreground/80">
                {isIsolated ? "每次独立对话" : "沿用同一对话"}
              </span>
              {channels.length > 0 ? (
                channels.map((ch) => (
                  <span
                    key={ch}
                    className="inline-flex items-center gap-1 rounded-md bg-muted/70 px-2 py-0.5 text-[11.5px] font-medium text-foreground/80"
                  >
                    {ch === "邮件" ? (
                      <Mail className="size-3 text-muted-foreground" />
                    ) : ch === "飞书群" ? (
                      <MessageSquare className="size-3 text-muted-foreground" />
                    ) : (
                      <Bell className="size-3 text-muted-foreground" />
                    )}
                    {ch}
                  </span>
                ))
              ) : (
                <span className="inline-flex items-center rounded-md bg-muted/70 px-2 py-0.5 text-[11.5px] text-muted-foreground">
                  静默不通知
                </span>
              )}
            </div>

            <button
              type="button"
              onClick={() => setShowPrompt((v) => !v)}
              className="inline-flex cursor-pointer items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
            >
              {showPrompt ? "收起指令" : "查看完整指令"}
              <ChevronDown
                className={`size-3.5 transition-transform ${showPrompt ? "rotate-180" : ""}`}
              />
            </button>
          </div>

          {showPrompt && (
            <div className="mt-2.5 space-y-2 border-t border-border/60 pt-2.5 text-[13px] leading-relaxed text-foreground/85">
              {task.spec.kind === "agent" ? (
                <p className="whitespace-pre-wrap">{task.spec.prompt}</p>
              ) : (
                <p className="text-muted-foreground">按预设规则自动执行。</p>
              )}
              {task.checkpoint?.summary && (
                <div className="rounded-lg bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
                  <span className="font-medium text-foreground">上次执行接力摘要：</span>
                  {task.checkpoint.summary}
                </div>
              )}
            </div>
          )}
        </div>

        {/* 最近一次运行（全宽主卡） */}
        <div className="overflow-hidden rounded-2xl border border-border/80 bg-card">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/60 px-5 py-3.5">
            <div className="flex flex-wrap items-center gap-2.5">
              <span
                className={`size-2 shrink-0 rounded-full ${
                  latestRun ? runDotClass(latestRun) : statusDotClass(task)
                }`}
              />
              <span className="text-[13.5px] font-semibold text-foreground">最近一次运行</span>
              <span className="text-xs tabular-nums text-muted-foreground">
                {latestRun ? formatDateTime(latestRun.startedAt) : "尚未运行"}
              </span>
              {latestRun && (
                <span className="text-[11px] text-muted-foreground">
                  · {triggerLabel(latestRun.triggerSource)}
                  {latestRun.durationMs !== null
                    ? ` · ${formatDuration(latestRun.durationMs)}`
                    : ""}
                </span>
              )}
              {latestApprovalCount > 0 ? (
                <Badge variant="warn">{latestApprovalCount} 项待确认</Badge>
              ) : latestRun?.status === "failed" ? (
                <Badge variant="err">运行失败</Badge>
              ) : latestRun?.status === "skipped" ? (
                <Badge variant="outline">已跳过</Badge>
              ) : latestRun?.status === "running" || latestRun?.status === "waiting" ? (
                <Badge variant="lumi">执行中</Badge>
              ) : null}
            </div>

            <div className="flex items-center gap-2">
              {canWrite && latestRun && latestRun.status === "failed" && !isErr && (
                <Button
                  size="sm"
                  variant="outline"
                  className="h-8 rounded-full px-3 text-xs"
                  disabled={retryingRunId === latestRun.id}
                  onClick={() => void handleRetryRun(latestRun)}
                >
                  <RotateCcw className="size-3" /> 重新运行
                </Button>
              )}
              {primaryConversationId && (
                <Button
                  size="sm"
                  className="h-8 rounded-full px-4 text-xs font-medium"
                  onClick={() => onOpenConversation(primaryConversationId, task.title)}
                >
                  进入本次对话 <ArrowRight className="ml-0.5 size-3.5" />
                </Button>
              )}
            </div>
          </div>

          <div className="space-y-2.5 px-5 py-4">
            {loadingRuns && !latestRun ? (
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <Loader2 className="size-3.5 animate-spin" /> 加载运行记录…
              </div>
            ) : !latestRun ? (
              <p className="text-[13.5px] text-muted-foreground">
                任务已就绪，将在计划时间自动触发；也可以点击右上角「立即运行」马上体验一次。
              </p>
            ) : (
              <>
                <p
                  className={`text-[13.5px] leading-relaxed ${
                    latestRun.status === "failed"
                      ? "text-[var(--status-err-fg)]"
                      : "text-foreground/90"
                  }`}
                >
                  {latestRun.status === "failed"
                    ? formatTaskErrorForUser(latestRun.error, "failed")
                    : latestRun.summary ||
                      (latestRun.status === "running"
                        ? "正在执行本轮任务，请稍候…"
                        : "本轮执行已完成")}
                </p>
                {latestApprovalCount > 0 && (
                  <p className="text-xs text-[var(--status-warn-fg)]">
                    本轮生成了 {latestApprovalCount}{" "}
                    张待签核卡片，点击「进入本次对话」即可审核确认。
                  </p>
                )}
              </>
            )}
          </div>
        </div>

        {/* 历史运行记录（按月分组） */}
        <div className="mt-1 flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-[14px] font-semibold text-foreground">
              历史运行记录{historyRuns.length > 0 ? `（${historyRuns.length}）` : ""}
            </h2>

            <div className="inline-flex items-center rounded-lg bg-muted/70 p-0.5 text-xs">
              {(
                [
                  ["all", "全部"],
                  ["approval", "有待确认"],
                  ["abnormal", "异常与跳过"],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setHistoryFilter(key)}
                  className={`cursor-pointer rounded-md px-2.5 py-1 font-medium transition-colors ${
                    historyFilter === key
                      ? "bg-card text-foreground shadow-2xs"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {groupedHistory.length === 0 ? (
            <div className="rounded-2xl border border-border/80 bg-card py-10 text-center text-xs text-muted-foreground">
              {historyRuns.length === 0 ? "暂无更早的运行记录" : "暂无符合筛选条件的运行记录"}
            </div>
          ) : (
            groupedHistory.map((group) => (
              <div key={group.month} className="flex flex-col gap-2">
                <div className="px-1 text-xs font-medium text-muted-foreground">{group.month}</div>
                <div className="overflow-hidden rounded-2xl border border-border/80 bg-card divide-y divide-border/60">
                  {group.items.map((run) => {
                    const approvals = Array.isArray(run.artifacts?.approvalIds)
                      ? run.artifacts.approvalIds.length
                      : 0;
                    const text =
                      run.status === "failed"
                        ? formatTaskErrorForUser(run.error, "failed")
                        : run.summary || "执行完成";
                    return (
                      <button
                        key={run.id}
                        type="button"
                        onClick={() => setInspectingRun(run)}
                        className="group flex w-full cursor-pointer items-center gap-3.5 px-5 py-3.5 text-left transition-colors hover:bg-muted/40"
                      >
                        <span className={`size-2 shrink-0 rounded-full ${runDotClass(run)}`} />
                        <span className="w-28 shrink-0 text-[13px] font-medium tabular-nums text-foreground">
                          {formatDateTime(run.startedAt)}
                        </span>
                        <span
                          className={`min-w-0 flex-1 truncate text-[13px] ${
                            run.status === "failed"
                              ? "text-[var(--status-err-fg)]"
                              : "text-muted-foreground"
                          }`}
                        >
                          {text}
                        </span>
                        <div className="flex shrink-0 items-center gap-2">
                          {run.durationMs !== null && (
                            <span className="hidden text-[11.5px] tabular-nums text-muted-foreground sm:inline">
                              {formatDuration(run.durationMs)}
                            </span>
                          )}
                          {run.status === "failed" && <Badge variant="err">失败</Badge>}
                          {run.status === "skipped" && (
                            <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                              已跳过
                            </span>
                          )}
                          {approvals > 0 && <Badge variant="warn">{approvals} 待确认</Badge>}
                          <ChevronRight className="size-3.5 text-muted-foreground/50 transition-transform group-hover:translate-x-0.5 group-hover:text-muted-foreground" />
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      {/* 历史单次运行详情弹窗 */}
      <Dialog open={Boolean(inspectingRun)} onOpenChange={(o) => !o && setInspectingRun(null)}>
        <DialogContent className="rounded-2xl sm:max-w-[500px]">
          <DialogHeader>
            <DialogTitle>{task.title}</DialogTitle>
            <DialogDescription>
              {inspectingRun
                ? `${formatDateTime(inspectingRun.startedAt)} · ${triggerLabel(inspectingRun.triggerSource)}${
                    inspectingRun.durationMs !== null
                      ? ` · 耗时 ${formatDuration(inspectingRun.durationMs)}`
                      : ""
                  }`
                : ""}
            </DialogDescription>
          </DialogHeader>
          {inspectingRun && (
            <div className="space-y-4">
              <div className="rounded-xl border border-border/80 bg-muted/30 p-3.5 text-sm leading-relaxed text-foreground">
                {inspectingRun.status === "failed"
                  ? formatTaskErrorForUser(inspectingRun.error, "failed")
                  : inspectingRun.summary || "本次执行已完成。"}
              </div>
              <div className="flex flex-wrap items-center justify-end gap-2">
                {canWrite &&
                  task.status !== "paused" &&
                  task.status !== "canceled" &&
                  task.status !== "completed" &&
                  task.status !== "failed" && (
                    <Button
                      size="sm"
                      variant="outline"
                      className="rounded-full"
                      disabled={retryingRunId === inspectingRun.id}
                      onClick={() => void handleRetryRun(inspectingRun)}
                    >
                      <RotateCcw className="size-3.5" /> 重新运行一次
                    </Button>
                  )}
                {inspectingRun.conversationId && (
                  <Button
                    size="sm"
                    className="rounded-full"
                    onClick={() => {
                      const cid = inspectingRun.conversationId;
                      setInspectingRun(null);
                      if (cid) onOpenConversation(cid, task.title);
                    }}
                  >
                    进入本次对话 <ArrowRight className="size-3.5" />
                  </Button>
                )}
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
