export type LocalTaskSchedule =
  | { kind: "once"; runAt: string; label?: string }
  | { kind: "interval"; everySec: number; label?: string }
  | { kind: "cron"; expr: string; timezone?: string; label?: string };

const DEFAULT_TIMEZONE = "Asia/Shanghai";

function parseCronField(
  field: string,
  min: number,
  max: number,
  map7To0 = false,
): Set<number> | null {
  const out = new Set<number>();
  for (const rawPart of field.split(",")) {
    const part = rawPart.trim();
    if (!part) return null;
    const [rangePart, stepPart, extra] = part.split("/");
    if (extra !== undefined || !rangePart) return null;
    const step = stepPart !== undefined ? Number(stepPart) : 1;
    if (!Number.isInteger(step) || step <= 0) return null;

    let start: number;
    let end: number;
    if (rangePart === "*") {
      start = min;
      end = max;
    } else if (rangePart.includes("-")) {
      const [aStr, bStr, rExtra] = rangePart.split("-");
      if (rExtra !== undefined) return null;
      start = Number(aStr);
      end = Number(bStr);
      if (
        !Number.isInteger(start) ||
        !Number.isInteger(end) ||
        start < min ||
        end > max ||
        start > end
      ) {
        return null;
      }
    } else {
      const single = Number(rangePart);
      if (!Number.isInteger(single) || single < min || single > max) return null;
      start = single;
      end = stepPart !== undefined ? max : single;
    }

    for (let v = start; v <= end; v += step) {
      out.add(map7To0 && v === 7 ? 0 : v);
    }
  }
  return out.size > 0 ? out : null;
}

interface ParsedCron {
  minutes: Set<number>;
  hours: Set<number>;
  doms: Set<number>;
  months: Set<number>;
  dows: Set<number>;
  domWildcard: boolean;
  dowWildcard: boolean;
}

export function parseCronExpr(expr: string): ParsedCron | null {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) return null;
  const [mField, hField, domField, monField, dowField] = parts as [
    string,
    string,
    string,
    string,
    string,
  ];
  const minutes = parseCronField(mField, 0, 59);
  const hours = parseCronField(hField, 0, 23);
  const doms = parseCronField(domField, 1, 31);
  const months = parseCronField(monField, 1, 12);
  const dows = parseCronField(dowField, 0, 7, true);
  if (!minutes || !hours || !doms || !months || !dows) return null;
  return {
    minutes,
    hours,
    doms,
    months,
    dows,
    domWildcard: domField.trim() === "*",
    dowWildcard: dowField.trim() === "*",
  };
}

const WEEKDAY_MAP: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

function getZonedDateParts(
  date: Date,
  timeZone: string,
): { minute: number; hour: number; day: number; month: number; dow: number } {
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hour12: false,
      month: "numeric",
      day: "numeric",
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: DEFAULT_TIMEZONE,
      hour12: false,
      month: "numeric",
      day: "numeric",
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
    });
  }
  const parts = formatter.formatToParts(date);
  let month = 1;
  let day = 1;
  let hour = 0;
  let minute = 0;
  let dow = 0;
  for (const p of parts) {
    if (p.type === "month") month = Number(p.value);
    else if (p.type === "day") day = Number(p.value);
    else if (p.type === "hour") hour = Number(p.value) % 24;
    else if (p.type === "minute") minute = Number(p.value);
    else if (p.type === "weekday") dow = WEEKDAY_MAP[p.value] ?? 0;
  }
  return { minute, hour, day, month, dow };
}

function matchesCron(
  cron: ParsedCron,
  z: { minute: number; hour: number; day: number; month: number; dow: number },
): boolean {
  if (!cron.months.has(z.month) || !cron.hours.has(z.hour) || !cron.minutes.has(z.minute)) {
    return false;
  }
  const domMatch = cron.doms.has(z.day);
  const dowMatch = cron.dows.has(z.dow);
  if (cron.domWildcard && cron.dowWildcard) return true;
  if (cron.domWildcard) return dowMatch;
  if (cron.dowWildcard) return domMatch;
  return domMatch || dowMatch;
}

/** 计算给定调度规则未来 count 次触发时间（严格大于 fromMs，毫秒时间戳）。 */
export function computeNextRunTimestamps(
  schedule: LocalTaskSchedule | null | undefined,
  fromMs = Date.now(),
  count = 5,
): number[] {
  if (!schedule || count <= 0) return [];

  if (schedule.kind === "once") {
    const t = Date.parse(schedule.runAt);
    if (!Number.isFinite(t) || t <= fromMs) return [];
    return [t];
  }

  if (schedule.kind === "interval") {
    const everyMs = Math.max(60, Math.round(schedule.everySec)) * 1000;
    const out: number[] = [];
    for (let i = 1; i <= count; i += 1) {
      out.push(fromMs + everyMs * i);
    }
    return out;
  }

  const parsed = parseCronExpr(schedule.expr);
  if (!parsed) return [];
  const tz = schedule.timezone?.trim() || DEFAULT_TIMEZONE;

  // 从下一整分钟开始步进扫描（最多扫描 366 天）
  const out: number[] = [];
  let cursor = Math.floor(fromMs / 60_000) * 60_000 + 60_000;
  const maxCursor = cursor + 366 * 24 * 60 * 60_000;

  while (cursor <= maxCursor && out.length < count) {
    const z = getZonedDateParts(new Date(cursor), tz);
    if (!parsed.months.has(z.month)) {
      // 跳过当前小时直接跨天步进加速
      cursor += 24 * 60 * 60_000 - z.hour * 60 * 60_000 - z.minute * 60_000;
      continue;
    }
    const dayOk =
      (parsed.domWildcard && parsed.dowWildcard) ||
      (parsed.domWildcard && parsed.dows.has(z.dow)) ||
      (parsed.dowWildcard && parsed.doms.has(z.day)) ||
      (!parsed.domWildcard &&
        !parsed.dowWildcard &&
        (parsed.doms.has(z.day) || parsed.dows.has(z.dow)));
    if (!dayOk) {
      cursor += (24 - z.hour) * 60 * 60_000 - z.minute * 60_000;
      continue;
    }
    if (!parsed.hours.has(z.hour)) {
      cursor += (60 - z.minute) * 60_000;
      continue;
    }
    if (matchesCron(parsed, z)) {
      out.push(cursor);
    }
    cursor += 60_000;
  }

  return out;
}

const CN_WEEKDAY_TO_CRON: Record<string, number> = {
  日: 0,
  天: 0,
  一: 1,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
};

function parseChineseTime(text: string): { hour: number; minute: number } | null {
  // 09:30 / 9:00
  const colon = /(?:(上午|早上|凌晨|中午|下午|晚上|晚间)\s*)?(\d{1,2})\s*[:：]\s*(\d{2})/.exec(
    text,
  );
  if (colon?.[2] && colon[3]) {
    let h = Number(colon[2]);
    const m = Number(colon[3]);
    const period = colon[1] ?? "";
    if ((period === "下午" || period === "晚上" || period === "晚间") && h < 12) h += 12;
    if (h >= 0 && h <= 23 && m >= 0 && m <= 59) return { hour: h, minute: m };
  }

  // 早上 9 点半 / 下午 3 点 15 / 9点
  const cn =
    /(?:(上午|早上|凌晨|中午|下午|晚上|晚间)\s*)?(\d{1,2})\s*[点時时](?:\s*(半)|(\d{1,2})\s*分?)?/.exec(
      text,
    );
  if (cn?.[2]) {
    let h = Number(cn[2]);
    const m = cn[3] === "半" ? 30 : cn[4] ? Number(cn[4]) : 0;
    const period = cn[1] ?? "";
    if ((period === "下午" || period === "晚上" || period === "晚间") && h < 12) h += 12;
    if (h >= 0 && h <= 23 && m >= 0 && m <= 59) return { hour: h, minute: m };
  }
  return null;
}

/**
 * 解析中文自然语言或标准 5 位 Cron 表达式为 LocalTaskSchedule。
 */
export function parseNaturalScheduleText(
  rawText: string,
  timezone = DEFAULT_TIMEZONE,
): LocalTaskSchedule | null {
  const text = rawText.trim();
  if (!text) return null;

  // 1. 直接 5 位 Cron 表达式
  if (parseCronExpr(text)) {
    return { kind: "cron", expr: text.replace(/\s+/g, " "), timezone };
  }

  // 2. 间隔表达式：每 30 分钟 / 每隔 2 小时 / 每 3 天
  const intervalMatch = /每(?:隔)?\s*(\d+)\s*(分钟|分|小时|个小时|天|日)/.exec(text);
  if (intervalMatch?.[1] && intervalMatch[2]) {
    const n = Number(intervalMatch[1]);
    const unit = intervalMatch[2];
    if (Number.isInteger(n) && n > 0) {
      if (unit === "分钟" || unit === "分") {
        return { kind: "interval", everySec: Math.max(60, n * 60), label: `每 ${n} 分钟` };
      }
      if (unit === "小时" || unit === "个小时") {
        return { kind: "interval", everySec: n * 3600, label: `每 ${n} 小时` };
      }
      if (unit === "天" || unit === "日") {
        return { kind: "interval", everySec: n * 86400, label: `每 ${n} 天` };
      }
    }
  }
  if (/每小时/.test(text)) {
    return { kind: "interval", everySec: 3600, label: "每 1 小时" };
  }

  const time = parseChineseTime(text) ?? { hour: 9, minute: 0 };
  const p2 = (n: number) => String(n).padStart(2, "0");
  const hm = `${p2(time.hour)}:${p2(time.minute)}`;

  // 3. 工作日 / 周末
  if (/工作日/.test(text)) {
    return {
      kind: "cron",
      expr: `${time.minute} ${time.hour} * * 1-5`,
      timezone,
      label: `工作日 ${hm}`,
    };
  }
  if (/周末/.test(text)) {
    return {
      kind: "cron",
      expr: `${time.minute} ${time.hour} * * 6,0`,
      timezone,
      label: `周末 ${hm}`,
    };
  }

  // 4. 每周一三五 / 每周一、周三 / 每周日
  const weeklyMatch = /每周([一二三四五六日天、,，和及周\s]+)/.exec(text);
  if (weeklyMatch?.[1]) {
    const days = new Set<number>();
    for (const ch of weeklyMatch[1]) {
      const d = CN_WEEKDAY_TO_CRON[ch];
      if (d !== undefined) days.add(d);
    }
    if (days.size > 0) {
      const ordered = [...days].sort((a, b) => (a === 0 ? 7 : a) - (b === 0 ? 7 : b));
      const names = ordered.map((d) =>
        d === 0 ? "日" : ["日", "一", "二", "三", "四", "五", "六"][d],
      );
      return {
        kind: "cron",
        expr: `${time.minute} ${time.hour} * * ${ordered.join(",")}`,
        timezone,
        label: `每周${names.join("、")} ${hm}`,
      };
    }
  }

  // 5. 每月 X 号/日
  const monthlyMatch = /每月\s*(\d{1,2})\s*[号日]/.exec(text);
  if (monthlyMatch?.[1]) {
    const dom = Number(monthlyMatch[1]);
    if (dom >= 1 && dom <= 31) {
      return {
        kind: "cron",
        expr: `${time.minute} ${time.hour} ${dom} * *`,
        timezone,
        label: `每月 ${dom} 日 ${hm}`,
      };
    }
  }

  // 6. 每天 / 每日 / 明早 / 含具体时刻
  if (/每[天日]/.test(text) || parseChineseTime(text) !== null) {
    return {
      kind: "cron",
      expr: `${time.minute} ${time.hour} * * *`,
      timezone,
      label: `每天 ${hm}`,
    };
  }

  return null;
}

export function formatLocalScheduleLabel(schedule: LocalTaskSchedule | null | undefined): string {
  if (!schedule) return "单次执行";
  if (schedule.label?.trim()) return schedule.label.trim();
  if (schedule.kind === "once") return "单次执行";
  if (schedule.kind === "interval") {
    const sec = schedule.everySec;
    if (sec % 86400 === 0) return `每 ${sec / 86400} 天`;
    if (sec % 3600 === 0) return `每 ${sec / 3600} 小时`;
    return `每 ${Math.max(1, Math.round(sec / 60))} 分钟`;
  }
  return schedule.expr;
}
