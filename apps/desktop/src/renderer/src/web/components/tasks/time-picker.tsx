import { Calendar, ChevronDown, Clock } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

const HOURS = Array.from({ length: 24 }, (_, i) => i);
const MINUTE_STEPS = Array.from({ length: 12 }, (_, i) => i * 5);
const QUICK_TIMES = ["08:00", "09:00", "12:00", "18:00", "21:00"] as const;
const WEEK_HEADERS = ["日", "一", "二", "三", "四", "五", "六"] as const;

function p2(n: number): string {
  return String(n).padStart(2, "0");
}

function parseTimeStr(raw: string): { hour: number; minute: number } | null {
  const s = raw.trim().replace("：", ":");
  const colon = /^(\d{1,2}):(\d{1,2})$/.exec(s);
  if (colon) {
    const h = Number(colon[1]);
    const m = Number(colon[2]);
    if (Number.isInteger(h) && Number.isInteger(m) && h >= 0 && h <= 23 && m >= 0 && m <= 59) {
      return { hour: h, minute: m };
    }
    return null;
  }
  const compact = /^(\d{2})(\d{2})$/.exec(s);
  if (compact) {
    const h = Number(compact[1]);
    const m = Number(compact[2]);
    if (h >= 0 && h <= 23 && m >= 0 && m <= 59) {
      return { hour: h, minute: m };
    }
  }
  return null;
}

/** 24 小时制双列时间选择器（支持直接键盘键入精确分钟，也可从快捷项与时/分滚轮点选） */
export function TimePicker({
  value,
  onChange,
  ariaLabel = "执行时间",
}: {
  value: string;
  onChange: (next: string) => void;
  ariaLabel?: string;
}) {
  const parsed = parseTimeStr(value) ?? { hour: 9, minute: 0 };
  const formatted = `${p2(parsed.hour)}:${p2(parsed.minute)}`;
  const [draft, setDraft] = useState(formatted);
  const [open, setOpen] = useState(false);
  const focusedRef = useRef(false);

  const boxRef = useRef<HTMLDivElement>(null);
  const hourListRef = useRef<HTMLDivElement>(null);
  const minListRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!focusedRef.current) {
      setDraft(formatted);
    }
  }, [formatted]);

  const minuteOptions = useMemo(() => {
    if (MINUTE_STEPS.includes(parsed.minute)) return MINUTE_STEPS;
    return [...MINUTE_STEPS, parsed.minute].sort((a, b) => a - b);
  }, [parsed.minute]);

  useEffect(() => {
    if (!open) return;
    requestAnimationFrame(() => {
      for (const list of [hourListRef.current, minListRef.current]) {
        const el = list?.querySelector<HTMLElement>("[data-selected='1']");
        if (list && el) {
          list.scrollTop = el.offsetTop - list.clientHeight / 2 + el.clientHeight / 2;
        }
      }
    });
  }, [open]);

  const commit = (hour: number, minute: number) => {
    const next = `${p2(hour)}:${p2(minute)}`;
    setDraft(next);
    onChange(next);
  };

  const commitDraftOrReset = (raw: string) => {
    const p = parseTimeStr(raw);
    if (p) {
      commit(p.hour, p.minute);
    } else {
      setDraft(formatted);
    }
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverAnchor asChild>
        <div
          ref={boxRef}
          className={cn(
            "inline-flex h-8 w-[108px] items-center rounded-lg border border-border/80 bg-card transition-colors hover:border-foreground/30",
            open && "border-foreground/40 ring-1 ring-ring",
          )}
        >
          <Clock className="ml-2.5 size-3.5 shrink-0 text-muted-foreground" />
          <input
            type="text"
            inputMode="numeric"
            aria-label={ariaLabel}
            value={draft}
            onFocus={() => {
              focusedRef.current = true;
              setOpen(true);
            }}
            onClick={() => setOpen(true)}
            onChange={(e) => {
              const nextRaw = e.target.value;
              setDraft(nextRaw);
              setOpen(true);
              // 仅在输入完整两位 HH:mm 时实时同步,避免敲到 09:3 时被立刻改写成 09:03 打断输入
              if (/^\d{2}[:：]\d{2}$/.test(nextRaw.trim())) {
                const p = parseTimeStr(nextRaw);
                if (p) onChange(`${p2(p.hour)}:${p2(p.minute)}`);
              }
            }}
            onBlur={() => {
              focusedRef.current = false;
              commitDraftOrReset(draft);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                focusedRef.current = false;
                commitDraftOrReset(draft);
                setOpen(false);
                (e.target as HTMLInputElement).blur();
              } else if (e.key === "Escape") {
                e.preventDefault();
                focusedRef.current = false;
                setDraft(formatted);
                setOpen(false);
                (e.target as HTMLInputElement).blur();
              }
            }}
            className="h-full min-w-0 flex-1 bg-transparent pl-1.5 font-mono text-xs font-medium tabular-nums text-foreground outline-none"
          />
          <button
            type="button"
            tabIndex={-1}
            aria-label="展开时间选择"
            onClick={() => setOpen((v) => !v)}
            className="grid h-full w-6 shrink-0 cursor-pointer place-items-center text-muted-foreground hover:text-foreground"
          >
            <ChevronDown className={cn("size-3 transition-transform", open && "rotate-180")} />
          </button>
        </div>
      </PopoverAnchor>

      <PopoverContent
        align="end"
        className="w-[260px] p-2.5"
        onOpenAutoFocus={(e) => e.preventDefault()}
        onInteractOutside={(e) => {
          if (boxRef.current?.contains(e.target as Node)) e.preventDefault();
        }}
      >
        {/* 常用时间快捷行 */}
        <div className="mb-2 grid grid-cols-5 gap-1 border-b border-border/60 pb-2">
          {QUICK_TIMES.map((t) => {
            const active = t === formatted;
            return (
              <button
                key={t}
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  const p = parseTimeStr(t);
                  if (p) commit(p.hour, p.minute);
                  setOpen(false);
                }}
                className={cn(
                  "cursor-pointer rounded-md py-1 text-center font-mono text-[11px] tabular-nums transition-colors",
                  active
                    ? "bg-foreground font-medium text-background"
                    : "text-muted-foreground hover:bg-muted hover:text-foreground",
                )}
              >
                {t}
              </button>
            );
          })}
        </div>

        {/* 双列 时 / 分 滚轮 */}
        <div className="grid grid-cols-2 gap-1.5">
          <div>
            <div className="mb-1 text-center text-[10px] font-medium text-muted-foreground">时</div>
            <div
              ref={hourListRef}
              className="relative max-h-[188px] space-y-0.5 overflow-y-auto pr-0.5"
            >
              {HOURS.map((h) => {
                const active = h === parsed.hour;
                return (
                  <button
                    key={h}
                    type="button"
                    data-selected={active ? "1" : "0"}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => commit(h, parsed.minute)}
                    className={cn(
                      "flex w-full cursor-pointer items-center justify-center rounded-lg py-1 font-mono text-xs tabular-nums transition-colors",
                      active
                        ? "bg-foreground font-semibold text-background"
                        : "text-foreground/80 hover:bg-muted hover:text-foreground",
                    )}
                  >
                    {p2(h)}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="border-l border-border/50 pl-1.5">
            <div className="mb-1 text-center text-[10px] font-medium text-muted-foreground">分</div>
            <div
              ref={minListRef}
              className="relative max-h-[188px] space-y-0.5 overflow-y-auto pr-0.5"
            >
              {minuteOptions.map((m) => {
                const active = m === parsed.minute;
                return (
                  <button
                    key={m}
                    type="button"
                    data-selected={active ? "1" : "0"}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      commit(parsed.hour, m);
                      setOpen(false);
                    }}
                    className={cn(
                      "flex w-full cursor-pointer items-center justify-center rounded-lg py-1 font-mono text-xs tabular-nums transition-colors",
                      active
                        ? "bg-foreground font-semibold text-background"
                        : "text-foreground/80 hover:bg-muted hover:text-foreground",
                    )}
                  >
                    {p2(m)}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}

function parseYmd(raw: string): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw.trim());
  if (m) {
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    if (!Number.isNaN(d.getTime())) return d;
  }
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

function toYmd(d: Date): string {
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
}

/** 轻量月历日期选择器（单次定时任务用，与时间选择器视觉统一） */
export function DatePicker({
  value,
  onChange,
  ariaLabel = "执行日期",
}: {
  value: string;
  onChange: (next: string) => void;
  ariaLabel?: string;
}) {
  const selected = parseYmd(value);
  const [open, setOpen] = useState(false);
  const [viewMonth, setViewMonth] = useState(
    () => new Date(selected.getFullYear(), selected.getMonth(), 1),
  );

  useEffect(() => {
    if (open) {
      const s = parseYmd(value);
      setViewMonth(new Date(s.getFullYear(), s.getMonth(), 1));
    }
  }, [open, value]);

  const today = new Date();
  today.setHours(0, 0, 0, 0);

  const cells = useMemo(() => {
    const first = new Date(viewMonth.getFullYear(), viewMonth.getMonth(), 1);
    const start = new Date(first);
    start.setDate(1 - first.getDay());
    return Array.from({ length: 42 }, (_, i) => {
      const d = new Date(start);
      d.setDate(start.getDate() + i);
      return d;
    });
  }, [viewMonth]);

  const pickDate = (d: Date) => {
    onChange(toYmd(d));
    setOpen(false);
  };

  const quickOffset = (delta: number) => {
    const d = new Date(today);
    d.setDate(d.getDate() + delta);
    pickDate(d);
  };

  const selectedYmd = toYmd(selected);
  const todayYmd = toYmd(today);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={ariaLabel}
          className={cn(
            "inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-border/80 bg-card px-2.5 text-xs font-medium text-foreground transition-colors hover:border-foreground/30",
            open && "border-foreground/40 ring-1 ring-ring",
          )}
        >
          <Calendar className="size-3.5 text-muted-foreground" />
          <span className="font-mono tabular-nums">{selectedYmd}</span>
          <ChevronDown
            className={cn(
              "size-3 text-muted-foreground transition-transform",
              open && "rotate-180",
            )}
          />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[264px] p-3">
        <div className="mb-2 flex items-center justify-between">
          <span className="text-xs font-semibold text-foreground">
            {viewMonth.getFullYear()} 年 {viewMonth.getMonth() + 1} 月
          </span>
          <div className="flex gap-1">
            <button
              type="button"
              aria-label="上个月"
              onClick={() =>
                setViewMonth(new Date(viewMonth.getFullYear(), viewMonth.getMonth() - 1, 1))
              }
              className="grid size-7 cursor-pointer place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <ChevronDown className="size-3.5 rotate-90" />
            </button>
            <button
              type="button"
              aria-label="下个月"
              onClick={() =>
                setViewMonth(new Date(viewMonth.getFullYear(), viewMonth.getMonth() + 1, 1))
              }
              className="grid size-7 cursor-pointer place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <ChevronDown className="size-3.5 -rotate-90" />
            </button>
          </div>
        </div>

        <div className="grid grid-cols-7 text-center text-[11px] text-muted-foreground">
          {WEEK_HEADERS.map((w) => (
            <span key={w} className="py-1">
              {w}
            </span>
          ))}
        </div>

        <div className="grid grid-cols-7 gap-y-0.5">
          {cells.map((d) => {
            const ymd = toYmd(d);
            const inMonth = d.getMonth() === viewMonth.getMonth();
            const isPast = d.getTime() < today.getTime();
            const isSel = ymd === selectedYmd;
            const isToday = ymd === todayYmd;
            return (
              <button
                key={ymd}
                type="button"
                disabled={isPast}
                onClick={() => pickDate(d)}
                className={cn(
                  "mx-auto grid size-8 cursor-pointer place-items-center rounded-lg font-mono text-xs tabular-nums transition-colors",
                  isSel ? "bg-foreground font-semibold text-background" : "hover:bg-muted",
                  !isSel && isToday && "ring-1 ring-border",
                  !inMonth && !isSel && "text-muted-foreground/50",
                  isPast && "cursor-not-allowed text-muted-foreground/30 hover:bg-transparent",
                )}
              >
                {d.getDate()}
              </button>
            );
          })}
        </div>

        <div className="mt-2 flex items-center justify-between border-t border-border/60 pt-2 text-xs">
          <div className="flex gap-1">
            <button
              type="button"
              onClick={() => quickOffset(0)}
              className="cursor-pointer rounded-md px-2 py-1 text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              今天
            </button>
            <button
              type="button"
              onClick={() => quickOffset(1)}
              className="cursor-pointer rounded-md px-2 py-1 text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              明天
            </button>
            <button
              type="button"
              onClick={() => quickOffset(2)}
              className="cursor-pointer rounded-md px-2 py-1 text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              后天
            </button>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}
