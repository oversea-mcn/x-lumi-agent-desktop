import type { EngineKind, SessionRuntimeState } from "@lumi-desktop/shared";
import {
  Check,
  ChevronDown,
  Clock,
  FileText,
  Image as ImageIcon,
  Loader2,
  Mail,
  Pencil,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  formatAccountsForPrompt,
  MentionPicker,
  SelectedAccountsStrip,
  useAtMention,
} from "@/components/chat/mention-picker";
import {
  SlashSkillPicker,
  type SlashSkillPickerHandle,
  useSlashSkill,
} from "@/components/chat/slash-skill-picker";
import { DatePicker, TimePicker } from "@/components/tasks/time-picker";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Switch } from "@/components/ui/switch";
import {
  type AssetInfo,
  type Caller,
  type DeliveryChannelItem,
  type SchedulePreviewResult,
  type SocialConnection,
  type TaskDeliveryChannelType,
  type TaskDeliveryMode,
  type TaskItem,
  type TaskSchedule,
  type TaskSessionMode,
  tasksApi,
} from "@/lib/api";

export interface PromptStarterPreset {
  id: string;
  title: string;
  description: string;
  prompt: string;
  schedule: TaskSchedule;
  scheduleHint: string;
}

const BASE_TIMEZONE_OPTIONS: ReadonlyArray<{ id: string; label: string }> = [
  { id: "Asia/Shanghai", label: "中国时间 (UTC+8)" },
  { id: "Asia/Taipei", label: "台北时间 (UTC+8)" },
  { id: "Asia/Tokyo", label: "东京时间 (UTC+9)" },
  { id: "America/New_York", label: "纽约时间 (美东)" },
  { id: "America/Los_Angeles", label: "洛杉矶时间 (美西)" },
  { id: "Europe/London", label: "伦敦时间" },
  { id: "Europe/Madrid", label: "马德里时间" },
  { id: "UTC", label: "协调世界时 (UTC)" },
];

const DELIVERY_MODE_OPTIONS: ReadonlyArray<{ id: TaskDeliveryMode; label: string; hint: string }> =
  [
    { id: "action_needed", label: "仅需关注时提醒", hint: "无事安静跳过，有产出或异常时提醒" },
    { id: "always", label: "每次完成都提醒", hint: "无论结果如何，每轮结束都通知" },
    { id: "failure_only", label: "仅失败时提醒", hint: "正常完成静默，出错时第一时间告警" },
    { id: "never", label: "静默不提醒", hint: "仅保留在运行历史中，不推送通知" },
  ];

type RepeatMode = "daily" | "weekly" | "monthly" | "interval" | "cron";
type IntervalUnit = "minute" | "hour" | "day";

const REPEAT_MODE_TABS: ReadonlyArray<{ id: RepeatMode; label: string }> = [
  { id: "daily", label: "每天" },
  { id: "weekly", label: "每周" },
  { id: "monthly", label: "每月" },
  { id: "interval", label: "固定间隔" },
  { id: "cron", label: "高级 Cron" },
];

const WEEKDAY_BUTTONS: ReadonlyArray<{ num: number; short: string }> = [
  { num: 1, short: "一" },
  { num: 2, short: "二" },
  { num: 3, short: "三" },
  { num: 4, short: "四" },
  { num: 5, short: "五" },
  { num: 6, short: "六" },
  { num: 0, short: "日" },
];

const CRON_QUICK_EXAMPLES: ReadonlyArray<{ label: string; expr: string }> = [
  { label: "工作日白天每30分", expr: "*/30 9-18 * * 1-5" },
  { label: "每天早晚各一次", expr: "0 9,21 * * *" },
  { label: "每季度首日 09:00", expr: "0 9 1 1,4,7,10 *" },
];

function p2(n: number): string {
  return String(n).padStart(2, "0");
}

function defaultDateStr(): string {
  const d = new Date();
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
}

function detectBrowserTimezone(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (tz?.trim()) return tz.trim();
  } catch {
    /* ignore */
  }
  return "Asia/Shanghai";
}

function parseIntListField(
  field: string,
  min: number,
  max: number,
  mapSevenToZero = false,
): number[] | null {
  const out = new Set<number>();
  for (const part of field.split(",")) {
    const t = part.trim();
    if (!t) return null;
    if (t.includes("/")) return null;
    if (t.includes("-")) {
      const [aStr, bStr, extra] = t.split("-");
      if (extra !== undefined) return null;
      const a = Number(aStr);
      const b = Number(bStr);
      if (!Number.isInteger(a) || !Number.isInteger(b) || a < min || b > max || a > b) return null;
      for (let v = a; v <= b; v++) out.add(mapSevenToZero && v === 7 ? 0 : v);
    } else {
      const v = Number(t);
      if (!Number.isInteger(v) || v < min || v > max) return null;
      out.add(mapSevenToZero && v === 7 ? 0 : v);
    }
  }
  return out.size > 0 ? [...out] : null;
}

interface ParsedFormSchedule {
  repeat: boolean;
  mode: RepeatMode;
  timeStr: string;
  weekdays: number[];
  monthDays: number[];
  everyValue: number;
  everyUnit: IntervalUnit;
  cronExpr: string;
  timezone: string;
  onceDate: string;
}

function parseScheduleToFormState(
  schedule: TaskSchedule | null | undefined,
  fallbackTz: string,
): ParsedFormSchedule {
  const base: ParsedFormSchedule = {
    repeat: true,
    mode: "daily",
    timeStr: "09:00",
    weekdays: [1, 3, 5],
    monthDays: [1],
    everyValue: 2,
    everyUnit: "hour",
    cronExpr: "0 9 * * 1-5",
    timezone: fallbackTz,
    onceDate: defaultDateStr(),
  };
  if (!schedule) {
    return { ...base, repeat: false };
  }
  if (schedule.kind === "once") {
    const d = new Date(schedule.runAt);
    const valid = !Number.isNaN(d.getTime());
    return {
      ...base,
      repeat: false,
      onceDate: valid
        ? `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`
        : base.onceDate,
      timeStr: valid ? `${p2(d.getHours())}:${p2(d.getMinutes())}` : "09:00",
    };
  }
  if (schedule.kind === "interval") {
    if (schedule.everySec >= 86400 && schedule.everySec % 86400 === 0) {
      return {
        ...base,
        repeat: true,
        mode: "interval",
        everyValue: Math.max(1, Math.round(schedule.everySec / 86400)),
        everyUnit: "day",
      };
    }
    if (schedule.everySec >= 3600 && schedule.everySec % 3600 === 0) {
      return {
        ...base,
        repeat: true,
        mode: "interval",
        everyValue: Math.max(1, Math.round(schedule.everySec / 3600)),
        everyUnit: "hour",
      };
    }
    return {
      ...base,
      repeat: true,
      mode: "interval",
      everyValue: Math.max(1, Math.round(schedule.everySec / 60)),
      everyUnit: "minute",
    };
  }

  const tz = schedule.timezone ?? fallbackTz;
  const parts = schedule.expr.trim().split(/\s+/);
  if (parts.length === 5) {
    const [mStr, hStr, dom, mon, dow] = parts as [string, string, string, string, string];
    const m = Number(mStr);
    const h = Number(hStr);
    if (
      Number.isInteger(m) &&
      Number.isInteger(h) &&
      m >= 0 &&
      m <= 59 &&
      h >= 0 &&
      h <= 23 &&
      mon === "*"
    ) {
      const timeStr = `${p2(h)}:${p2(m)}`;
      if (dom === "*" && dow === "*") {
        return {
          ...base,
          repeat: true,
          mode: "daily",
          timeStr,
          timezone: tz,
          cronExpr: schedule.expr,
        };
      }
      if (dom === "*" && dow !== "*") {
        const days = parseIntListField(dow, 0, 7, true);
        if (days) {
          return {
            ...base,
            repeat: true,
            mode: "weekly",
            timeStr,
            weekdays: days,
            timezone: tz,
            cronExpr: schedule.expr,
          };
        }
      }
      if (dow === "*" && dom !== "*") {
        const mdays = parseIntListField(dom, 1, 31);
        if (mdays) {
          return {
            ...base,
            repeat: true,
            mode: "monthly",
            timeStr,
            monthDays: mdays.sort((a, b) => a - b),
            timezone: tz,
            cronExpr: schedule.expr,
          };
        }
      }
    }
  }
  return {
    ...base,
    repeat: true,
    mode: "cron",
    cronExpr: schedule.expr,
    timezone: tz,
  };
}

function formatPreviewTime(iso: string, timeZone: string): string {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    const parts = new Intl.DateTimeFormat("zh-CN", {
      timeZone,
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      weekday: "short",
      hour12: false,
    }).formatToParts(d);
    const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
    return `${get("month")}/${get("day")}(${get("weekday").replace("周", "")}) ${get("hour")}:${get("minute")}`;
  } catch {
    return iso;
  }
}

function formatReferencedAssetsForPrompt(assets: readonly AssetInfo[]): string {
  if (assets.length === 0) return "";
  return assets
    .map((a) => {
      const tag = a.kind === "document" ? "资料文档" : a.kind === "video" ? "视频素材" : "图片素材";
      return `- ${tag}：${a.name} (assetId: ${a.id})`;
    })
    .join("\n");
}

/** 自由 Prompt 驱动的定时任务创建/编辑弹窗（无写死模板表单，支持 @ 引用资源、/ 调用技能、任意灵活周期与实时触发预览） */
const TASK_RUNTIME_OPTIONS: ReadonlyArray<{ kind: EngineKind; label: string }> = [
  { kind: "pi", label: "Lumi 内置" },
  { kind: "acp-claude", label: "Claude Code" },
  { kind: "acp-codex", label: "Codex" },
  { kind: "acp-antigravity", label: "Antigravity" },
  { kind: "acp-gemini", label: "Gemini CLI" },
];

export function ScheduleFormDialog({
  identity,
  workspaceId,
  userEmail,
  feishuChannels,
  defaultRuntime,
  availableEngines,
  runtimeCatalogs,
  editingTask,
  preset,
  onOpenNotificationSettings,
  onClose,
  onSaved,
  onCanceled,
  onToast,
}: {
  identity: Caller;
  workspaceId: string;
  userEmail?: string | null;
  feishuChannels: DeliveryChannelItem[];
  defaultRuntime?: { engineKind: EngineKind; modelId: string | null };
  availableEngines?: Partial<Record<EngineKind, boolean>>;
  runtimeCatalogs?: Partial<Record<EngineKind, SessionRuntimeState>>;
  editingTask: TaskItem | null;
  preset: PromptStarterPreset | null;
  onOpenNotificationSettings?: () => void;
  onClose: () => void;
  onSaved: (task: TaskItem) => Promise<void>;
  onCanceled: () => Promise<void>;
  onToast?: (msg: string) => void;
}) {
  const defaultTz = useMemo(() => detectBrowserTimezone(), []);
  const timezoneOptions = useMemo(() => {
    if (BASE_TIMEZONE_OPTIONS.some((t) => t.id === defaultTz)) return BASE_TIMEZONE_OPTIONS;
    return [{ id: defaultTz, label: `本地时区 (${defaultTz})` }, ...BASE_TIMEZONE_OPTIONS];
  }, [defaultTz]);

  const initSched = useMemo(
    () =>
      parseScheduleToFormState(
        editingTask?.schedule ??
          preset?.schedule ?? { kind: "cron", expr: "0 9 * * *", timezone: defaultTz },
        defaultTz,
      ),
    [editingTask, preset, defaultTz],
  );

  const [title, setTitle] = useState(editingTask?.title ?? preset?.title ?? "");
  const [showTitleInput, setShowTitleInput] = useState(Boolean(editingTask || preset?.title));
  const [prompt, setPrompt] = useState(
    editingTask?.spec.kind === "agent" ? editingTask.spec.prompt : (preset?.prompt ?? ""),
  );

  // @ 引用素材/知识库/账号 + / 调用技能（复用工作区真实选择器）
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const slashPickerRef = useRef<SlashSkillPickerHandle>(null);
  const mention = useAtMention(setPrompt);
  const slashSkill = useSlashSkill(setPrompt);
  const [referencedAssets, setReferencedAssets] = useState<AssetInfo[]>([]);
  const [referencedAccounts, setReferencedAccounts] = useState<SocialConnection[]>([]);

  const [repeat, setRepeat] = useState(initSched.repeat);
  const [mode, setMode] = useState<RepeatMode>(initSched.mode);
  const [timeStr, setTimeStr] = useState(initSched.timeStr);
  const [weekdays, setWeekdays] = useState<number[]>(initSched.weekdays);
  const [monthDays, setMonthDays] = useState<number[]>(initSched.monthDays);
  const [everyValue, setEveryValue] = useState(initSched.everyValue);
  const [everyUnit, setEveryUnit] = useState<IntervalUnit>(initSched.everyUnit);
  const [cronExpr, setCronExpr] = useState(initSched.cronExpr);
  const [timezone, setTimezone] = useState(initSched.timezone);
  const [onceDate, setOnceDate] = useState(initSched.onceDate);

  const [sessionMode, setSessionMode] = useState<TaskSessionMode>(
    editingTask?.sessionMode ?? "isolated",
  );
  const [taskEngineKind, setTaskEngineKind] = useState<EngineKind | "">(
    (editingTask?.engineKind as EngineKind | null) ?? "",
  );
  const [taskModelId, setTaskModelId] = useState<string>(editingTask?.modelId ?? "");
  const [deliveryMode, setDeliveryMode] = useState<TaskDeliveryMode>(
    editingTask?.deliveryPolicy?.mode ?? "action_needed",
  );
  const [channels, setChannels] = useState<TaskDeliveryChannelType[]>(
    editingTask?.deliveryPolicy?.channels ?? ["in_app"],
  );
  const [emailTo, setEmailTo] = useState(editingTask?.deliveryPolicy?.emailTo ?? "");
  const [feishuChannelId, setFeishuChannelId] = useState(
    editingTask?.deliveryPolicy?.feishuChannelId ?? "",
  );

  const [tzOpen, setTzOpen] = useState(false);
  const [deliveryOpen, setDeliveryOpen] = useState(false);
  const [stopConfirm, setStopConfirm] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // 实时调度预览状态
  const [preview, setPreview] = useState<SchedulePreviewResult | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);

  const enabledFeishuChannels = useMemo(
    () => feishuChannels.filter((c) => c.enabled),
    [feishuChannels],
  );

  // 根据当前表单实时构造待提交的 schedule / scheduleText
  const builtScheduleInput = useMemo((): {
    schedule?: TaskSchedule;
    scheduleText?: string;
    timezone: string;
    localError?: string;
  } => {
    const [hRaw, mRaw] = timeStr.split(":");
    const hh = Number(hRaw ?? 9);
    const mm = Number(mRaw ?? 0);
    const validTime =
      Number.isInteger(hh) && Number.isInteger(mm) && hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59;

    if (!repeat) {
      if (!onceDate || !validTime) {
        return { timezone, localError: "请选择有效的执行日期和时间" };
      }
      return {
        scheduleText: `${onceDate} ${p2(hh)}:${p2(mm)}`,
        timezone,
      };
    }

    if (mode === "daily") {
      if (!validTime) return { timezone, localError: "请选择有效的执行时间" };
      return {
        schedule: {
          kind: "cron",
          expr: `${mm} ${hh} * * *`,
          timezone,
        },
        timezone,
      };
    }

    if (mode === "weekly") {
      if (!validTime) return { timezone, localError: "请选择有效的执行时间" };
      if (weekdays.length === 0) return { timezone, localError: "请至少选择 1 个星期几" };
      const ordered = [1, 2, 3, 4, 5, 6, 0].filter((d) => weekdays.includes(d));
      return {
        schedule: {
          kind: "cron",
          expr: `${mm} ${hh} * * ${ordered.join(",")}`,
          timezone,
        },
        timezone,
      };
    }

    if (mode === "monthly") {
      if (!validTime) return { timezone, localError: "请选择有效的执行时间" };
      if (monthDays.length === 0) return { timezone, localError: "请至少选择每月中的 1 个日期" };
      const sorted = [...new Set(monthDays)].sort((a, b) => a - b);
      return {
        schedule: {
          kind: "cron",
          expr: `${mm} ${hh} ${sorted.join(",")} * *`,
          timezone,
        },
        timezone,
      };
    }

    if (mode === "interval") {
      const v = Math.max(1, Math.floor(everyValue || 1));
      const mult = everyUnit === "day" ? 86400 : everyUnit === "hour" ? 3600 : 60;
      return {
        schedule: {
          kind: "interval",
          everySec: v * mult,
        },
        timezone,
      };
    }

    // 高级 Cron
    const trimmed = cronExpr.trim().replace(/\s+/g, " ");
    if (!trimmed) return { timezone, localError: "请输入标准 5 段 Cron 表达式（分 时 日 月 周）" };
    return {
      schedule: {
        kind: "cron",
        expr: trimmed,
        timezone,
      },
      timezone,
    };
  }, [
    repeat,
    onceDate,
    timeStr,
    mode,
    weekdays,
    monthDays,
    everyValue,
    everyUnit,
    cronExpr,
    timezone,
  ]);

  // 防抖调用服务端实时校验并预览未来 3 次触发时间
  useEffect(() => {
    if (builtScheduleInput.localError) {
      setPreview(null);
      setPreviewError(builtScheduleInput.localError);
      setPreviewLoading(false);
      return;
    }
    let cancelled = false;
    setPreviewLoading(true);
    const timer = window.setTimeout(() => {
      void tasksApi
        .previewSchedule(identity, {
          schedule: builtScheduleInput.schedule,
          scheduleText: builtScheduleInput.scheduleText,
          timezone: builtScheduleInput.timezone,
          count: 3,
        })
        .then((res) => {
          if (cancelled) return;
          setPreview(res);
          setPreviewError(null);
        })
        .catch((err) => {
          if (cancelled) return;
          setPreview(null);
          setPreviewError(err instanceof Error ? err.message : "调度规则无效");
        })
        .finally(() => {
          if (!cancelled) setPreviewLoading(false);
        });
    }, 200);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [identity, builtScheduleInput]);

  const toggleWeekday = (day: number) => {
    setWeekdays((prev) => {
      if (prev.includes(day)) {
        if (prev.length === 1) return prev;
        return prev.filter((d) => d !== day);
      }
      return [...prev, day];
    });
  };

  const toggleMonthDay = (day: number) => {
    setMonthDays((prev) => {
      if (prev.includes(day)) {
        if (prev.length === 1) return prev;
        return prev.filter((d) => d !== day);
      }
      return [...prev, day].sort((a, b) => a - b);
    });
  };

  const toggleChannel = (ch: TaskDeliveryChannelType) => {
    setChannels((prev) => {
      if (prev.includes(ch)) {
        if (prev.length === 1) return prev;
        return prev.filter((x) => x !== ch);
      }
      return [...prev, ch];
    });
  };

  const composeFinalPrompt = (): string => {
    const sections = [prompt.trim()];
    const accountLine = formatAccountsForPrompt(referencedAccounts);
    const assetLines = formatReferencedAssetsForPrompt(referencedAssets);
    if (accountLine || assetLines) {
      const refs: string[] = ["\n[引用上下文]"];
      if (accountLine) refs.push(accountLine);
      if (assetLines) refs.push(assetLines);
      sections.push(refs.join("\n"));
    }
    return sections.join("\n").trim();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const finalPrompt = composeFinalPrompt();
    if (!finalPrompt) {
      setFormError("请填写任务内容");
      return;
    }
    if (previewError || builtScheduleInput.localError) {
      setFormError(previewError ?? builtScheduleInput.localError ?? "请检查执行时间配置");
      return;
    }
    if (
      deliveryMode !== "never" &&
      channels.includes("email") &&
      emailTo.trim() &&
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailTo.trim())
    ) {
      setFormError("收件邮箱格式不对，请检查后重试");
      return;
    }

    const deliveryPolicy = {
      mode: deliveryMode,
      channels,
      emailTo: channels.includes("email") ? emailTo.trim() || null : null,
      feishuChannelId: channels.includes("feishu_webhook") ? feishuChannelId || null : null,
    };

    const schedulePatch = builtScheduleInput.schedule
      ? { schedule: builtScheduleInput.schedule, timezone: builtScheduleInput.timezone }
      : { scheduleText: builtScheduleInput.scheduleText, timezone: builtScheduleInput.timezone };

    setSubmitting(true);
    try {
      const runtimePatch = {
        engineKind: taskEngineKind || null,
        modelId: taskEngineKind && taskModelId ? taskModelId : null,
      };
      if (editingTask) {
        const updated = await tasksApi.update(identity, editingTask.id, {
          title: title.trim() || undefined,
          prompt: finalPrompt,
          ...schedulePatch,
          sessionMode,
          deliveryPolicy,
          ...runtimePatch,
        });
        onToast?.(`已更新「${updated.title}」`);
        await onSaved(updated);
      } else {
        const created = await tasksApi.create(identity, workspaceId, {
          title: title.trim() || undefined,
          prompt: finalPrompt,
          ...schedulePatch,
          sessionMode,
          deliveryPolicy,
          ...runtimePatch,
          autoWake: false,
        });
        onToast?.(`已创建定时任务「${created.title}」`);
        await onSaved(created);
      }
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "保存定时任务失败");
    } finally {
      setSubmitting(false);
    }
  };

  const handleStopTask = async () => {
    if (!editingTask) return;
    if (!stopConfirm) {
      setStopConfirm(true);
      return;
    }
    setSubmitting(true);
    try {
      await tasksApi.cancel(identity, editingTask.id, { reason: "用户手动停止定时任务" });
      onToast?.(`已停止「${editingTask.title}」`);
      await onCanceled();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "停止任务失败");
    } finally {
      setSubmitting(false);
    }
  };

  const tzLabel = timezoneOptions.find((t) => t.id === timezone)?.label ?? timezone;
  const deliveryModeLabel =
    DELIVERY_MODE_OPTIONS.find((d) => d.id === deliveryMode)?.label ?? "仅需关注时提醒";

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto rounded-2xl p-6 sm:max-w-[580px]">
        <DialogHeader className="pb-1">
          <DialogTitle className="text-base font-semibold">
            {editingTask ? "编辑定时任务" : "设置定时任务"}
          </DialogTitle>
          <DialogDescription className="sr-only">
            自由编写任务指令，按需引用素材、账号或技能，并配置执行时间与通知方式
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4">
          {/* 可选任务名称：新建默认自动按首句生成，随时点开自定义 */}
          {showTitleInput ? (
            <div className="flex items-center gap-2">
              <Input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="任务名称（留空则自动按指令首句生成）"
                className="h-9 rounded-xl text-sm"
                maxLength={80}
              />
            </div>
          ) : (
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>名称将按指令首句自动生成</span>
              <button
                type="button"
                onClick={() => setShowTitleInput(true)}
                className="inline-flex cursor-pointer items-center gap-1 text-foreground/80 hover:text-foreground"
              >
                <Pencil className="size-3" /> 自定义名称
              </button>
            </div>
          )}

          {/* 顶部自由 Prompt 编辑框 + 真实 @ 引用素材/知识库/账号 + / 调用技能 */}
          <div className="overflow-hidden rounded-2xl border border-border/80 bg-card focus-within:ring-1 focus-within:ring-ring">
            {(referencedAccounts.length > 0 || referencedAssets.length > 0) && (
              <div className="border-b border-border/50 bg-muted/20 px-3 pt-2.5 pb-1">
                <SelectedAccountsStrip
                  accounts={referencedAccounts}
                  onRemove={(cid) =>
                    setReferencedAccounts((prev) => prev.filter((a) => a.connectionId !== cid))
                  }
                />
                {referencedAssets.length > 0 && (
                  <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
                    {referencedAssets.map((asset) => (
                      <span
                        key={asset.id}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-border/80 bg-card px-2 py-0.5 text-xs text-foreground"
                      >
                        {asset.kind === "document" ? (
                          <FileText className="size-3.5 text-muted-foreground" />
                        ) : (
                          <ImageIcon className="size-3.5 text-muted-foreground" />
                        )}
                        <span className="max-w-40 truncate">{asset.name}</span>
                        <button
                          type="button"
                          onClick={() =>
                            setReferencedAssets((prev) => prev.filter((x) => x.id !== asset.id))
                          }
                          aria-label={`移除 ${asset.name}`}
                          className="cursor-pointer text-muted-foreground hover:text-foreground"
                        >
                          <X className="size-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </div>
            )}

            <textarea
              ref={textareaRef}
              value={prompt}
              onChange={(e) => {
                const nextVal = e.target.value;
                const cursor = e.target.selectionStart;
                setPrompt(nextVal);
                if (slashSkill.handleTextChange(nextVal, cursor)) {
                  mention.close();
                } else if (mention.handleTextChange(nextVal, cursor)) {
                  slashSkill.close();
                }
              }}
              onKeyDown={(e) => {
                if (slashPickerRef.current?.handleKeyDown(e)) return;
                if (e.key === "Escape" && (mention.open || slashSkill.open)) {
                  e.stopPropagation();
                  mention.close();
                  slashSkill.close();
                }
              }}
              placeholder="说明每次到点要做什么，可输入 @ 引用素材/账号/资料，或 / 调用技能…"
              className="min-h-[120px] w-full resize-y bg-transparent px-4 py-3 text-sm leading-relaxed text-foreground outline-none placeholder:text-muted-foreground"
              required
            />

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/50 bg-muted/20 px-2.5 py-1.5">
              <div className="flex items-center gap-1">
                <MentionPicker
                  identity={identity}
                  workspaceId={workspaceId}
                  open={mention.open}
                  onOpenChange={(next) => {
                    if (next) slashSkill.close();
                    mention.handleOpenChange(next);
                  }}
                  externalQuery={mention.externalQuery}
                  preserveFocus={mention.preserveFocus}
                  selectedAssetIds={referencedAssets.map((a) => a.id)}
                  selectedAccountIds={referencedAccounts.map((a) => a.connectionId)}
                  onSelectAsset={(asset) => {
                    mention.consumeTrigger();
                    setReferencedAssets((prev) =>
                      prev.some((x) => x.id === asset.id) ? prev : [...prev, asset],
                    );
                    requestAnimationFrame(() => textareaRef.current?.focus());
                  }}
                  onSelectAccount={(conn) => {
                    mention.consumeTrigger();
                    setReferencedAccounts((prev) =>
                      prev.some((x) => x.connectionId === conn.connectionId)
                        ? prev
                        : [...prev, conn],
                    );
                    requestAnimationFrame(() => textareaRef.current?.focus());
                  }}
                  onError={onToast}
                />
                <SlashSkillPicker
                  ref={slashPickerRef}
                  identity={identity}
                  workspaceId={workspaceId}
                  open={slashSkill.open}
                  onOpenChange={(next) => {
                    if (next) mention.close();
                    slashSkill.handleOpenChange(next);
                  }}
                  externalQuery={slashSkill.externalQuery}
                  preserveFocus={slashSkill.preserveFocus}
                  onSelectSkill={(slug) => {
                    slashSkill.selectSkill(slug);
                    requestAnimationFrame(() => textareaRef.current?.focus());
                  }}
                  onError={onToast}
                />
              </div>
              <span className="pr-1 text-[11px] text-muted-foreground">
                输入 <code className="font-mono">@</code> 引用素材/账号/资料 ·{" "}
                <code className="font-mono">/</code> 调用技能
              </span>
            </div>
          </div>

          {/* 灵活调度设置卡片 */}
          <div className="divide-y divide-border/60 rounded-2xl border border-border/80 bg-card text-sm">
            <div className="flex items-center justify-between px-4 py-3">
              <span className="text-foreground">重复执行</span>
              <Switch checked={repeat} onCheckedChange={setRepeat} aria-label="重复执行" />
            </div>

            {repeat ? (
              <div className="space-y-3 px-4 py-3">
                {/* 5 种周期模式胶囊 */}
                <div className="flex flex-wrap items-center gap-1.5">
                  {REPEAT_MODE_TABS.map((tab) => {
                    const active = mode === tab.id;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setMode(tab.id)}
                        className={`cursor-pointer rounded-full px-3 py-1 text-xs font-medium transition-colors ${
                          active
                            ? "bg-foreground text-background"
                            : "bg-muted/70 text-muted-foreground hover:bg-muted hover:text-foreground"
                        }`}
                      >
                        {tab.label}
                      </button>
                    );
                  })}
                </div>

                {/* 每周多选 */}
                {mode === "weekly" && (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                      <span>可多选星期几</span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setWeekdays([1, 2, 3, 4, 5])}
                          className="cursor-pointer underline-offset-2 hover:text-foreground hover:underline"
                        >
                          工作日
                        </button>
                        <button
                          type="button"
                          onClick={() => setWeekdays([6, 0])}
                          className="cursor-pointer underline-offset-2 hover:text-foreground hover:underline"
                        >
                          周末
                        </button>
                        <button
                          type="button"
                          onClick={() => setWeekdays([1, 3, 5])}
                          className="cursor-pointer underline-offset-2 hover:text-foreground hover:underline"
                        >
                          一三五
                        </button>
                      </div>
                    </div>
                    <div className="flex items-center justify-between gap-1.5">
                      {WEEKDAY_BUTTONS.map((d) => {
                        const selected = weekdays.includes(d.num);
                        return (
                          <button
                            key={d.num}
                            type="button"
                            aria-pressed={selected}
                            onClick={() => toggleWeekday(d.num)}
                            className={`grid h-8 flex-1 cursor-pointer place-items-center rounded-lg text-xs transition-colors ${
                              selected
                                ? "bg-foreground font-medium text-background"
                                : "bg-muted/70 text-muted-foreground hover:bg-muted hover:text-foreground"
                            }`}
                          >
                            周{d.short}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* 每月多选日期 */}
                {mode === "monthly" && (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                      <span>选择每月执行日期（可多选）</span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setMonthDays([1])}
                          className="cursor-pointer underline-offset-2 hover:text-foreground hover:underline"
                        >
                          月初 1 日
                        </button>
                        <button
                          type="button"
                          onClick={() => setMonthDays([1, 15])}
                          className="cursor-pointer underline-offset-2 hover:text-foreground hover:underline"
                        >
                          1、15 日
                        </button>
                      </div>
                    </div>
                    <div className="grid grid-cols-8 gap-1">
                      {Array.from({ length: 31 }, (_, i) => i + 1).map((day) => {
                        const selected = monthDays.includes(day);
                        return (
                          <button
                            key={day}
                            type="button"
                            aria-pressed={selected}
                            onClick={() => toggleMonthDay(day)}
                            className={`grid h-7 cursor-pointer place-items-center rounded-md font-mono text-[11px] transition-colors ${
                              selected
                                ? "bg-foreground font-medium text-background"
                                : "bg-muted/60 text-muted-foreground hover:bg-muted hover:text-foreground"
                            }`}
                          >
                            {day}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* 固定间隔 */}
                {mode === "interval" && (
                  <div className="flex items-center gap-2 text-xs text-muted-foreground">
                    <span>每</span>
                    <Input
                      type="number"
                      min={1}
                      max={everyUnit === "minute" ? 1440 : everyUnit === "hour" ? 168 : 90}
                      value={everyValue}
                      onChange={(e) => setEveryValue(Math.max(1, Number(e.target.value) || 1))}
                      className="h-8 w-20 text-center font-mono text-xs text-foreground"
                    />
                    <div className="inline-flex rounded-lg border border-border bg-muted/40 p-0.5">
                      {(
                        [
                          { id: "minute", label: "分钟" },
                          { id: "hour", label: "小时" },
                          { id: "day", label: "天" },
                        ] as const
                      ).map((u) => (
                        <button
                          key={u.id}
                          type="button"
                          onClick={() => setEveryUnit(u.id)}
                          className={`cursor-pointer rounded-md px-2.5 py-1 text-xs transition-colors ${
                            everyUnit === u.id
                              ? "bg-card font-medium text-foreground shadow-xs"
                              : "text-muted-foreground hover:text-foreground"
                          }`}
                        >
                          {u.label}
                        </button>
                      ))}
                    </div>
                    <span>执行一次</span>
                  </div>
                )}

                {/* 高级 Cron */}
                {mode === "cron" && (
                  <div className="space-y-2">
                    <Input
                      value={cronExpr}
                      onChange={(e) => setCronExpr(e.target.value)}
                      placeholder="分 时 日 月 周，例如 15 9 * * 1,3,5"
                      className="h-9 rounded-xl font-mono text-xs"
                    />
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[11px] text-muted-foreground">常用：</span>
                      {CRON_QUICK_EXAMPLES.map((ex) => (
                        <button
                          key={ex.expr}
                          type="button"
                          onClick={() => setCronExpr(ex.expr)}
                          className="cursor-pointer rounded-full border border-border bg-muted/40 px-2.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:border-foreground/30 hover:text-foreground"
                        >
                          {ex.label}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            ) : null}

            {/* 精确时间 & 时区 */}
            {(!repeat ||
              mode === "daily" ||
              mode === "weekly" ||
              mode === "monthly" ||
              mode === "cron") && (
              <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
                <span className="text-foreground">
                  {!repeat ? "执行日期与时间" : mode === "cron" ? "时区" : "执行时间"}
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  {!repeat && (
                    <DatePicker value={onceDate} onChange={setOnceDate} ariaLabel="执行日期" />
                  )}
                  {(!repeat || mode === "daily" || mode === "weekly" || mode === "monthly") && (
                    <TimePicker value={timeStr} onChange={setTimeStr} ariaLabel="执行时间" />
                  )}
                  <Popover open={tzOpen} onOpenChange={setTzOpen}>
                    <PopoverTrigger asChild>
                      <button
                        type="button"
                        className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-lg border border-border/80 px-2.5 text-xs text-muted-foreground transition-colors hover:border-foreground/30 hover:text-foreground"
                      >
                        <span>{tzLabel}</span>
                        <ChevronDown className="size-3" />
                      </button>
                    </PopoverTrigger>
                    <PopoverContent align="end" className="w-52 p-1">
                      {timezoneOptions.map((tz) => (
                        <button
                          key={tz.id}
                          type="button"
                          onClick={() => {
                            setTimezone(tz.id);
                            setTzOpen(false);
                          }}
                          className={`flex w-full cursor-pointer items-center justify-between rounded-md px-2.5 py-1.5 text-xs hover:bg-muted ${
                            timezone === tz.id
                              ? "bg-muted font-medium text-foreground"
                              : "text-foreground/80"
                          }`}
                        >
                          <span>{tz.label}</span>
                          {timezone === tz.id && <Check className="size-3.5" />}
                        </button>
                      ))}
                    </PopoverContent>
                  </Popover>
                </div>
              </div>
            )}

            {/* 实时未来 3 次触发预览 */}
            <div className="flex items-start gap-2 bg-muted/25 px-4 py-2.5 text-xs">
              <Clock className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
              {previewLoading ? (
                <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                  <Loader2 className="size-3 animate-spin" /> 计算触发时间…
                </span>
              ) : previewError ? (
                <span className="text-[var(--status-err-fg)]">{previewError}</span>
              ) : preview && preview.nextRuns.length > 0 ? (
                <div className="min-w-0 flex-1 text-muted-foreground">
                  <span className="font-medium text-foreground">{preview.label ?? "已就绪"}</span>
                  <span className="mx-1.5">·</span>
                  <span>
                    接下来：
                    {preview.nextRuns.map((iso) => formatPreviewTime(iso, timezone)).join(" / ")}
                  </span>
                </div>
              ) : (
                <span className="text-muted-foreground">请配置执行时间</span>
              )}
            </div>
          </div>

          {/* 干净会话与主动触达设置卡片 */}
          <div className="divide-y divide-border/60 rounded-2xl border border-border/80 bg-card text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
              <span className="text-foreground">执行运行时</span>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  aria-label="执行运行时"
                  value={taskEngineKind}
                  onChange={(e) => {
                    const nextEng = e.target.value as EngineKind | "";
                    setTaskEngineKind(nextEng);
                    if (!nextEng) {
                      setTaskModelId("");
                    } else {
                      const cat = runtimeCatalogs?.[nextEng];
                      setTaskModelId(cat?.currentModel ?? cat?.models?.[0]?.value ?? "");
                    }
                  }}
                  className="h-8 cursor-pointer rounded-lg border border-border bg-card px-2.5 text-xs text-foreground outline-none"
                >
                  <option value="">
                    跟随默认（
                    {TASK_RUNTIME_OPTIONS.find((o) => o.kind === defaultRuntime?.engineKind)
                      ?.label ?? "Lumi 内置"}
                    ）
                  </option>
                  {TASK_RUNTIME_OPTIONS.map((opt) => {
                    const avail = opt.kind === "pi" || Boolean(availableEngines?.[opt.kind]);
                    return (
                      <option key={opt.kind} value={opt.kind} disabled={!avail}>
                        {opt.label}
                        {!avail ? "（未安装）" : ""}
                      </option>
                    );
                  })}
                </select>
                {taskEngineKind && (runtimeCatalogs?.[taskEngineKind]?.models?.length ?? 0) > 0 && (
                  <select
                    aria-label="执行模型"
                    value={taskModelId}
                    onChange={(e) => setTaskModelId(e.target.value)}
                    className="h-8 max-w-[180px] cursor-pointer rounded-lg border border-border bg-card px-2.5 text-xs text-foreground outline-none"
                  >
                    <option value="">默认模型</option>
                    {(runtimeCatalogs?.[taskEngineKind]?.models ?? []).map((m) => (
                      <option key={m.value} value={m.value}>
                        {m.name}
                      </option>
                    ))}
                  </select>
                )}
              </div>
            </div>

            <div className="flex items-center justify-between gap-3 px-4 py-3">
              <div>
                <div className="text-foreground">每次使用干净对话</div>
                <div className="text-[11px] text-muted-foreground">
                  靠记忆和上次摘要衔接历史，不把多天记录堆在同一对话
                </div>
              </div>
              <Switch
                checked={sessionMode === "isolated"}
                onCheckedChange={(v) => setSessionMode(v ? "isolated" : "thread")}
                aria-label="每次使用干净对话"
              />
            </div>

            <div className="flex items-center justify-between px-4 py-3">
              <span className="text-foreground">完成通知</span>
              <Popover open={deliveryOpen} onOpenChange={setDeliveryOpen}>
                <PopoverTrigger asChild>
                  <button
                    type="button"
                    className="inline-flex cursor-pointer items-center gap-1.5 text-sm text-muted-foreground transition-colors hover:text-foreground"
                  >
                    <span>{deliveryModeLabel}</span>
                    <ChevronDown className="size-3.5" />
                  </button>
                </PopoverTrigger>
                <PopoverContent align="end" className="w-64 p-1">
                  {DELIVERY_MODE_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => {
                        setDeliveryMode(opt.id);
                        setDeliveryOpen(false);
                      }}
                      className={`flex w-full cursor-pointer items-start justify-between gap-2 rounded-md px-2.5 py-2 text-left hover:bg-muted ${
                        deliveryMode === opt.id ? "bg-muted" : ""
                      }`}
                    >
                      <div>
                        <div className="text-xs font-medium text-foreground">{opt.label}</div>
                        <div className="text-[11px] text-muted-foreground">{opt.hint}</div>
                      </div>
                      {deliveryMode === opt.id && (
                        <Check className="mt-0.5 size-3.5 shrink-0 text-foreground" />
                      )}
                    </button>
                  ))}
                </PopoverContent>
              </Popover>
            </div>

            {deliveryMode !== "never" && (
              <div className="space-y-3 px-4 py-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-foreground">通知渠道</span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {(
                      [
                        { id: "in_app", label: "站内通知" },
                        { id: "email", label: "邮件" },
                        { id: "feishu_webhook", label: "飞书群" },
                      ] as const
                    ).map((ch) => {
                      const active = channels.includes(ch.id);
                      return (
                        <button
                          key={ch.id}
                          type="button"
                          onClick={() => toggleChannel(ch.id)}
                          className={`inline-flex cursor-pointer items-center gap-1 rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                            active
                              ? "border-foreground bg-foreground text-background"
                              : "border-border bg-transparent text-muted-foreground hover:border-foreground/30 hover:text-foreground"
                          }`}
                        >
                          {ch.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {channels.includes("email") && (
                  <div className="rounded-xl bg-muted/40 px-3 py-2.5">
                    <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                      <Mail className="size-3" />
                      <span>
                        默认发送到登录邮箱{userEmail ? `（${userEmail}）` : ""}，也可指定其他邮箱
                      </span>
                    </div>
                    <Input
                      type="email"
                      value={emailTo}
                      onChange={(e) => setEmailTo(e.target.value)}
                      placeholder={userEmail || "可选：输入指定收件邮箱"}
                      className="mt-2 h-8 rounded-lg bg-card text-xs"
                    />
                  </div>
                )}

                {channels.includes("feishu_webhook") && (
                  <div className="rounded-xl bg-muted/40 px-3 py-2.5">
                    {enabledFeishuChannels.length === 0 ? (
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span className="text-muted-foreground">
                          工作空间还没有启用中的飞书群机器人
                        </span>
                        {onOpenNotificationSettings && (
                          <button
                            type="button"
                            onClick={() => {
                              onClose();
                              onOpenNotificationSettings();
                            }}
                            className="cursor-pointer font-medium text-foreground underline-offset-2 hover:underline"
                          >
                            去配置飞书群 →
                          </button>
                        )}
                      </div>
                    ) : (
                      <div className="space-y-1.5">
                        <div className="text-[11px] text-muted-foreground">推送到飞书群</div>
                        <div className="flex flex-wrap gap-1.5">
                          <button
                            type="button"
                            onClick={() => setFeishuChannelId("")}
                            className={`cursor-pointer rounded-full border px-2.5 py-0.5 text-[11px] transition-colors ${
                              feishuChannelId === ""
                                ? "border-foreground bg-foreground text-background"
                                : "border-border bg-card text-muted-foreground hover:text-foreground"
                            }`}
                          >
                            默认飞书群
                          </button>
                          {enabledFeishuChannels.map((ch) => (
                            <button
                              key={ch.id}
                              type="button"
                              onClick={() => setFeishuChannelId(ch.id)}
                              className={`cursor-pointer rounded-full border px-2.5 py-0.5 text-[11px] transition-colors ${
                                feishuChannelId === ch.id
                                  ? "border-foreground bg-foreground text-background"
                                  : "border-border bg-card text-muted-foreground hover:text-foreground"
                              }`}
                            >
                              {ch.name}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>

          {formError && (
            <div className="rounded-xl border border-border bg-muted/40 px-3.5 py-2 text-xs text-[var(--status-err-fg)]">
              {formError}
            </div>
          )}

          {/* 底部操作条 */}
          <div className="flex items-center justify-end gap-2 pt-1">
            {editingTask &&
              editingTask.status !== "canceled" &&
              editingTask.status !== "completed" &&
              editingTask.status !== "failed" && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={submitting}
                  className="mr-auto text-[var(--status-err-fg)] hover:text-[var(--status-err-fg)]"
                  onClick={() => void handleStopTask()}
                >
                  {stopConfirm ? "确认停止任务" : "停止任务"}
                </Button>
              )}
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="rounded-full px-5"
              onClick={onClose}
              disabled={submitting}
            >
              取消
            </Button>
            <Button
              type="submit"
              size="sm"
              className="rounded-full px-5"
              disabled={submitting || !prompt.trim() || Boolean(previewError)}
            >
              {submitting ? (
                <>
                  <Loader2 className="size-3.5 animate-spin" /> 保存中…
                </>
              ) : editingTask ? (
                "保存"
              ) : (
                "创建"
              )}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
