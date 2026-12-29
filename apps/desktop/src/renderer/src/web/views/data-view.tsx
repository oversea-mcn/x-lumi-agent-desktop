import { Check, ChevronDown, Info, RefreshCw } from "lucide-react";
import * as React from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { PlatformIcon } from "@/components/platform-icon";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  type AnalyticsAdsDailyPoint,
  type AnalyticsSocialDailyPoint,
  adsApi,
  analyticsApi,
  type DevIdentity,
  type Me,
  type WorkspaceAnalyticsResponse,
} from "@/lib/api";
import { cn } from "@/lib/utils";

type RangeKey = "7" | "30" | "90" | "custom";

const RANGES: { key: Exclude<RangeKey, "custom">; label: string }[] = [
  { key: "7", label: "近 7 天" },
  { key: "30", label: "近 30 天" },
  { key: "90", label: "近 90 天" },
];

const PLATFORM_SERIES: { key: string; label: string; color: string }[] = [
  { key: "tiktok", label: "TikTok", color: "var(--plat-tiktok)" },
  { key: "youtube", label: "YouTube", color: "var(--plat-youtube)" },
  { key: "instagram", label: "Instagram", color: "var(--plat-instagram)" },
  { key: "facebook", label: "Facebook", color: "var(--plat-facebook)" },
  { key: "threads", label: "Threads", color: "var(--plat-threads)" },
  { key: "other", label: "其他", color: "var(--plat-other)" },
];

const AD_PLATFORM_SERIES: { key: "spendMeta" | "spendTikTok"; label: string; color: string }[] = [
  { key: "spendMeta", label: "Meta", color: "var(--plat-meta)" },
  { key: "spendTikTok", label: "TikTok", color: "var(--plat-tiktok)" },
];

const KNOWN_MAIN_PLATFORMS = new Set(["tiktok", "youtube", "instagram", "facebook", "threads"]);

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function addDaysIso(iso: string, delta: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}

function formatShortDate(iso: string): string {
  return `${Number(iso.slice(5, 7))}/${Number(iso.slice(8, 10))}`;
}

function formatAsOf(iso: string | null): string {
  if (!iso) return "尚未同步";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "尚未同步";
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const min = String(d.getMinutes()).padStart(2, "0");
  return `${mm}-${dd} ${hh}:${min}`;
}

const num = (n: number) => n.toLocaleString("en-US");
const compact = (n: number) =>
  n >= 1_000_000
    ? `${(n / 1_000_000).toFixed(1)}M`
    : n >= 10_000
      ? `${(n / 1000).toFixed(1)}k`
      : num(n);
const money = (n: number) => `$${num(Math.round(n))}`;
const axisFmt = (n: number, isMoney: boolean) => {
  const s =
    n >= 1_000_000
      ? `${+(n / 1_000_000).toFixed(1)}M`
      : n >= 1000
        ? `${+(n / 1000).toFixed(1)}k`
        : String(n);
  return isMoney ? `$${s}` : s;
};

interface ChartPoint {
  label: string;
  pending: boolean;
  [k: string]: number | string | boolean | null;
}

function bucketSocialPoints(daily: AnalyticsSocialDailyPoint[]): {
  weekly: boolean;
  fansPts: ChartPoint[];
  viewsPts: ChartPoint[];
  likesPts: ChartPoint[];
  commentsPts: ChartPoint[];
  postsPts: ChartPoint[];
} {
  const weekly = daily.length >= 90;
  const groups: { label: string; items: AnalyticsSocialDailyPoint[] }[] = [];
  if (!weekly) {
    for (const item of daily) {
      groups.push({ label: formatShortDate(item.date), items: [item] });
    }
  } else {
    for (let i = daily.length - 1; i >= 0; i -= 7) {
      const from = Math.max(0, i - 6);
      const slice = daily.slice(from, i + 1);
      const first = slice[0]?.date ?? "";
      groups.unshift({
        label:
          slice.length < 7
            ? `${formatShortDate(first)} 起(${slice.length}天)`
            : `${formatShortDate(first)} 起`,
        items: slice,
      });
    }
  }

  const sumOrNull = (vals: (number | null)[]): number | null => {
    let s = 0;
    let has = false;
    for (const v of vals) {
      if (v !== null) {
        s += v;
        has = true;
      }
    }
    return has ? s : null;
  };

  const fansPts: ChartPoint[] = [];
  const viewsPts: ChartPoint[] = [];
  const likesPts: ChartPoint[] = [];
  const commentsPts: ChartPoint[] = [];
  const postsPts: ChartPoint[] = [];

  for (const g of groups) {
    const last = g.items[g.items.length - 1];
    const pending = Boolean(last?.pending);
    let lastFans: number | null = null;
    for (let i = g.items.length - 1; i >= 0; i--) {
      if (g.items[i]?.fans !== null) {
        lastFans = g.items[i]?.fans ?? null;
        break;
      }
    }
    fansPts.push({
      label: g.label,
      pending,
      fans: lastFans,
      added: sumOrNull(g.items.map((x) => x.fansAdded)),
    });
    viewsPts.push({ label: g.label, pending, views: sumOrNull(g.items.map((x) => x.views)) });
    likesPts.push({ label: g.label, pending, likes: sumOrNull(g.items.map((x) => x.likes)) });
    commentsPts.push({
      label: g.label,
      pending,
      comments: sumOrNull(g.items.map((x) => x.comments)),
    });

    const postRow: ChartPoint = {
      label: g.label,
      pending,
      tiktok: 0,
      youtube: 0,
      instagram: 0,
      facebook: 0,
      threads: 0,
      other: 0,
    };
    for (const item of g.items) {
      for (const [plat, count] of Object.entries(item.postsByPlatform)) {
        const key = KNOWN_MAIN_PLATFORMS.has(plat) ? plat : "other";
        postRow[key] = Number(postRow[key] ?? 0) + count;
      }
    }
    postsPts.push(postRow);
  }

  return { weekly, fansPts, viewsPts, likesPts, commentsPts, postsPts };
}

function bucketAdsPoints(daily: AnalyticsAdsDailyPoint[]): {
  activePts: ChartPoint[];
  spendPts: ChartPoint[];
} {
  const weekly = daily.length >= 90;
  const groups: { label: string; items: AnalyticsAdsDailyPoint[] }[] = [];
  if (!weekly) {
    for (const item of daily) {
      groups.push({ label: formatShortDate(item.date), items: [item] });
    }
  } else {
    for (let i = daily.length - 1; i >= 0; i -= 7) {
      const from = Math.max(0, i - 6);
      const slice = daily.slice(from, i + 1);
      const first = slice[0]?.date ?? "";
      groups.unshift({
        label:
          slice.length < 7
            ? `${formatShortDate(first)} 起(${slice.length}天)`
            : `${formatShortDate(first)} 起`,
        items: slice,
      });
    }
  }

  const activePts: ChartPoint[] = [];
  const spendPts: ChartPoint[] = [];
  for (const g of groups) {
    const last = g.items[g.items.length - 1];
    const pending = Boolean(last?.pending);
    let lastActive: number | null = null;
    for (let i = g.items.length - 1; i >= 0; i--) {
      if (g.items[i]?.active !== null) {
        lastActive = g.items[i]?.active ?? null;
        break;
      }
    }
    activePts.push({ label: g.label, pending, active: lastActive });
    spendPts.push({
      label: g.label,
      pending,
      spendMeta: Math.round(g.items.reduce((s, x) => s + x.spendMeta, 0) * 100) / 100,
      spendTikTok: Math.round(g.items.reduce((s, x) => s + x.spendTikTok, 0) * 100) / 100,
    });
  }
  return { activePts, spendPts };
}

function Delta({ cur, prev }: { cur: number | null; prev: number | null }) {
  if (cur === null || prev === null || prev === 0) return null;
  const pct = ((cur - prev) / prev) * 100;
  const flat = Math.abs(pct) < 0.05;
  return (
    <span
      title="和上一个同样长的时间段比"
      className={cn(
        "rounded-full px-2 py-px text-xs font-semibold tabular-nums",
        flat
          ? "bg-muted text-muted-foreground"
          : pct > 0
            ? "bg-[var(--status-ok-bg)] text-[var(--status-ok-fg)]"
            : "bg-[var(--status-err-bg)] text-[var(--status-err-fg)]",
      )}
    >
      {flat ? "持平" : `${pct > 0 ? "↑" : "↓"} ${Math.abs(pct).toFixed(1)}%`}
    </span>
  );
}

function MetricCard({
  title,
  value,
  side,
  tip,
  children,
}: {
  title: string;
  value: React.ReactNode;
  side?: React.ReactNode;
  tip?: string;
  children: React.ReactNode;
}) {
  return (
    <Card className="flex flex-col gap-0 rounded-xl border-border/80 bg-card py-4 shadow-sm">
      <CardHeader className="flex flex-row items-center justify-between gap-2 px-6 py-0">
        <span className="inline-flex items-center gap-1 text-[13px] text-muted-foreground">
          {title}
          {tip && (
            <span
              title={tip}
              className="inline-flex cursor-help text-muted-foreground/70 hover:text-foreground"
            >
              <Info className="size-3.5" />
            </span>
          )}
        </span>
      </CardHeader>
      <CardContent className="px-6 pt-2.5 pb-0">
        <div className="mb-2.5 flex items-baseline gap-2">
          <span className="font-mono text-[24px] font-bold leading-tight tabular-nums">
            {value}
          </span>
          {side}
        </div>
        {children}
      </CardContent>
    </Card>
  );
}

const AXIS = {
  tickLine: false,
  axisLine: false,
  tickMargin: 8,
  tick: { fontSize: 11, fill: "var(--muted-foreground)" },
} as const;

function EmptyChart({ text = "暂无数据快照" }: { text?: string }) {
  return (
    <div className="flex h-[155px] items-center justify-center rounded-lg border border-dashed border-border/80 text-xs text-muted-foreground">
      {text}
    </div>
  );
}

/** 折线：已统计完的画实线，今日统计中的最后一格用虚线接上（对齐原型 DataView） */
function withPendingTail(points: ChartPoint[], key: string): ChartPoint[] {
  const n = points.length;
  const lastPending = n > 0 && Boolean(points[n - 1]?.pending);
  return points.map((p, i) => {
    const val = p[key] ?? null;
    return {
      ...p,
      [`${key}Solid`]: lastPending && i === n - 1 ? null : val,
      [`${key}Tail`]: lastPending && i >= n - 2 ? val : null,
    };
  });
}

function SimpleLineChart({
  points,
  dataKey,
  label,
  fmt,
  height = 155,
  zeroBase = true,
  extraTip,
}: {
  points: ChartPoint[];
  dataKey: string;
  label: string;
  fmt?: (n: number) => string;
  height?: number;
  zeroBase?: boolean;
  extraTip?: { key: string; label: string };
}) {
  const hasAny = points.some((p) => p[dataKey] !== null && p[dataKey] !== undefined);
  if (!hasAny) return <EmptyChart />;
  const data = withPendingTail(points, dataKey);
  const many = points.length > 20;
  return (
    <div style={{ height }} className="w-full">
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={data} margin={{ top: 10, right: 8, left: 0, bottom: 0 }}>
          <CartesianGrid vertical={false} stroke="var(--border)" strokeDasharray="3 3" />
          <XAxis dataKey="label" {...AXIS} minTickGap={16} />
          <YAxis
            {...AXIS}
            width={52}
            domain={zeroBase ? [0, "auto"] : ["auto", "auto"]}
            tickFormatter={(v) => axisFmt(Number(v), fmt === money)}
          />
          <Tooltip
            cursor={false}
            content={({ active, payload, label: tipLabel }) => {
              if (!active || !payload?.length) return null;
              const row = payload[0]?.payload as ChartPoint | undefined;
              const val = row?.[dataKey];
              if (val === null || val === undefined) return null;
              const extraVal = extraTip ? row?.[extraTip.key] : null;
              return (
                <div className="rounded-lg border border-border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-md">
                  <div className="mb-1 font-medium">{String(tipLabel)}</div>
                  <div className="flex justify-between gap-4">
                    <span className="text-muted-foreground">{label}</span>
                    <span className="font-mono font-medium tabular-nums">
                      {fmt ? fmt(Number(val)) : num(Number(val))}
                    </span>
                  </div>
                  {extraTip && extraVal !== null && extraVal !== undefined && (
                    <div className="flex justify-between gap-4">
                      <span className="text-muted-foreground">{extraTip.label}</span>
                      <span className="font-mono font-medium tabular-nums">
                        {Number(extraVal) >= 0
                          ? `+${num(Number(extraVal))}`
                          : num(Number(extraVal))}
                      </span>
                    </div>
                  )}
                  {row?.pending && (
                    <div className="mt-0.5 text-muted-foreground">今日数据统计中</div>
                  )}
                </div>
              );
            }}
          />
          <Line
            dataKey={`${dataKey}Tail`}
            type="linear"
            stroke="var(--chart-pending)"
            strokeWidth={2}
            strokeDasharray="4 3"
            dot={
              many ? false : { r: 3, fill: "var(--card)", strokeWidth: 2, strokeDasharray: "2 2" }
            }
            activeDot={{
              r: 4,
              fill: "var(--card)",
              stroke: "var(--chart-pending)",
              strokeWidth: 2,
            }}
            connectNulls={false}
            isAnimationActive={false}
            legendType="none"
          />
          <Line
            dataKey={`${dataKey}Solid`}
            type="linear"
            stroke="var(--chart-1)"
            strokeWidth={2}
            dot={many ? false : { r: 3, fill: "var(--card)", strokeWidth: 2 }}
            activeDot={{ r: 4, fill: "var(--card)", stroke: "var(--chart-1)", strokeWidth: 2 }}
            connectNulls={false}
            isAnimationActive={false}
          />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

function SimpleBarChart({
  points,
  dataKey,
  label,
  fmt,
  height = 155,
}: {
  points: ChartPoint[];
  dataKey: string;
  label: string;
  fmt?: (n: number) => string;
  height?: number;
}) {
  const hasAny = points.some((p) => p[dataKey] !== null && p[dataKey] !== undefined);
  if (!hasAny) return <EmptyChart />;
  return (
    <div style={{ height }} className="w-full">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={points} margin={{ top: 10, right: 4, left: 0, bottom: 0 }}>
          <CartesianGrid vertical={false} stroke="var(--border)" strokeDasharray="3 3" />
          <XAxis dataKey="label" {...AXIS} minTickGap={16} />
          <YAxis {...AXIS} width={52} tickFormatter={(v) => axisFmt(Number(v), fmt === money)} />
          <Tooltip
            cursor={{ fill: "var(--muted)", opacity: 0.4 }}
            content={({ active, payload, label: tipLabel }) => {
              if (!active || !payload?.length) return null;
              const row = payload[0]?.payload as ChartPoint | undefined;
              const val = row?.[dataKey];
              if (val === null || val === undefined) return null;
              return (
                <div className="rounded-lg border border-border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-md">
                  <div className="mb-1 font-medium">{String(tipLabel)}</div>
                  <div className="flex justify-between gap-4">
                    <span className="text-muted-foreground">{label}</span>
                    <span className="font-mono font-medium tabular-nums">
                      {fmt ? fmt(Number(val)) : num(Number(val))}
                    </span>
                  </div>
                  {row?.pending && (
                    <div className="mt-0.5 text-muted-foreground">今日数据统计中</div>
                  )}
                </div>
              );
            }}
          />
          <Bar dataKey={dataKey} radius={[4, 4, 0, 0]} maxBarSize={40} isAnimationActive={false}>
            {points.map((p) => (
              <Cell key={p.label} fill={p.pending ? "var(--chart-pending)" : "var(--chart-1)"} />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

function StackedBarChart({
  points,
  series,
  fmt,
  height = 155,
}: {
  points: ChartPoint[];
  series: { key: string; label: string; color: string }[];
  fmt?: (n: number) => string;
  height?: number;
}) {
  const activeSeries = series.filter((s) => points.some((p) => Number(p[s.key] ?? 0) > 0));
  const renderSeries = activeSeries.length > 0 ? activeSeries : series.slice(0, 2);
  const hasAny = activeSeries.length > 0;
  if (!hasAny) return <EmptyChart />;

  // 每一列找到实际有值的最顶层 key,保证每根堆叠柱顶部有统一圆角(与原型一致)
  const keys = renderSeries.map((s) => s.key);
  const topKeyByIdx = points.map((p) => {
    for (let i = keys.length - 1; i >= 0; i--) {
      if (Number(p[keys[i] ?? ""] ?? 0) > 0) return keys[i];
    }
    return keys[keys.length - 1];
  });

  return (
    <div style={{ height }} className="w-full">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={points} margin={{ top: 10, right: 4, left: 0, bottom: 0 }}>
          <CartesianGrid vertical={false} stroke="var(--border)" strokeDasharray="3 3" />
          <XAxis dataKey="label" {...AXIS} minTickGap={16} />
          <YAxis
            {...AXIS}
            width={52}
            allowDecimals={fmt === money}
            tickFormatter={(v) => axisFmt(Number(v), fmt === money)}
          />
          <Tooltip
            cursor={false}
            content={({ active, payload, label: tipLabel }) => {
              if (!active || !payload?.length) return null;
              const row = payload[0]?.payload as ChartPoint | undefined;
              const nonZero = renderSeries.filter((s) => Number(row?.[s.key] ?? 0) > 0);
              if (nonZero.length === 0) return null;
              return (
                <div className="rounded-lg border border-border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-md">
                  <div className="mb-1.5 font-medium">{String(tipLabel)}</div>
                  <div className="space-y-1">
                    {nonZero.map((s) => {
                      const v = Number(row?.[s.key] ?? 0);
                      return (
                        <div key={s.key} className="flex items-center justify-between gap-6">
                          <span className="flex items-center gap-1.5 text-muted-foreground">
                            <i
                              className="size-2.5 shrink-0 rounded-[2px]"
                              style={{ background: s.color }}
                            />
                            {s.label}
                          </span>
                          <span className="font-mono font-medium tabular-nums">
                            {fmt ? fmt(v) : num(v)}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                  {row?.pending && (
                    <div className="mt-1.5 text-muted-foreground">今日数据统计中</div>
                  )}
                </div>
              );
            }}
          />
          <Legend iconType="square" iconSize={8} wrapperStyle={{ fontSize: 12, paddingTop: 4 }} />
          {renderSeries.map((s) => (
            <Bar
              key={s.key}
              dataKey={s.key}
              name={s.label}
              stackId="s"
              fill={s.color}
              stroke="var(--card)"
              strokeWidth={1.5}
              maxBarSize={44}
              isAnimationActive={false}
              shape={(props: unknown) => {
                const {
                  x = 0,
                  y = 0,
                  width = 0,
                  height: h = 0,
                  fill,
                  index = 0,
                } = props as {
                  x?: number;
                  y?: number;
                  width?: number;
                  height?: number;
                  fill?: string;
                  index?: number;
                };
                if (h <= 0 || width <= 0) return <g />;
                const pending = points[index]?.pending;
                const isTop = topKeyByIdx[index] === s.key;
                const r = isTop ? Math.min(4, h / 2, width / 2) : 0;
                const d = isTop
                  ? `M${x},${y + r} Q${x},${y} ${x + r},${y} L${x + width - r},${y} Q${x + width},${y} ${x + width},${y + r} L${x + width},${y + h} L${x},${y + h} Z`
                  : `M${x},${y} L${x + width},${y} L${x + width},${y + h} L${x},${y + h} Z`;
                return (
                  <path
                    d={d}
                    fill={fill}
                    fillOpacity={pending ? 0.35 : 1}
                    stroke="var(--card)"
                    strokeWidth={1.5}
                  />
                );
              }}
            />
          ))}
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

function FilterPopover({
  allLabel,
  options,
  multiple,
  value,
  onChange,
}: {
  allLabel: string;
  options: { id: string; label: string; sub: string; platform?: string }[];
} & (
  | { multiple?: false; value: string | null; onChange: (id: string | null) => void }
  | { multiple: true; value: string[]; onChange: (ids: string[]) => void }
)) {
  const [open, setOpen] = React.useState(false);
  const all = multiple ? value.length === 0 || value.length === options.length : value === null;
  const isSelected = (id: string) =>
    multiple ? value.length === 0 || value.includes(id) : value === id;
  const label =
    multiple && value.length > 1
      ? `已选 ${value.length} 个`
      : options.find((o) => (multiple ? value.includes(o.id) : value === o.id))?.label;

  const select = (id: string | null) => {
    if (!multiple) {
      onChange(id);
      setOpen(false);
      return;
    }
    if (id === null) {
      onChange([]);
      return;
    }
    const base = value.length === 0 ? options.map((o) => o.id) : value;
    const next = base.includes(id) ? base.filter((v) => v !== id) : [...base, id];
    if (next.length === 0) return;
    onChange(next.length === options.length ? [] : next);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          className="h-8 gap-1.5 rounded-lg bg-card text-[13px] font-normal"
        >
          {all ? allLabel : (label ?? allLabel)}
          {all && options.length > 0 && (
            <span className="text-muted-foreground">{options.length} 个</span>
          )}
          <ChevronDown className="size-3.5 text-muted-foreground" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-64 p-1.5">
        <button
          type="button"
          onClick={() => select(null)}
          className="flex w-full cursor-pointer items-center justify-between rounded-lg px-2.5 py-2 text-left text-[13px] hover:bg-muted"
        >
          {allLabel}
          {all && <Check className="size-4" />}
        </button>
        {options.length > 0 && <div className="my-1 h-px bg-border" />}
        {options.map((o) => (
          <button
            key={o.id}
            type="button"
            onClick={() => select(o.id)}
            className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-muted"
          >
            {o.platform && (
              <PlatformIcon
                platform={o.platform}
                className="size-3.5 shrink-0 text-muted-foreground"
              />
            )}
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13px]">{o.label}</span>
              <span className="block truncate text-xs text-muted-foreground">{o.sub}</span>
            </span>
            {isSelected(o.id) && <Check className="size-4 shrink-0" />}
          </button>
        ))}
      </PopoverContent>
    </Popover>
  );
}

function Section({
  title,
  right,
  children,
}: {
  title: string;
  right?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="scroll-mt-20 space-y-3.5">
      <div className="flex items-center gap-2.5">
        <h2 className="mr-auto text-base font-bold">{title}</h2>
        {right}
      </div>
      {children}
    </section>
  );
}

export function AnalyticsView({
  identity,
  role,
  workspaceId,
  onToast,
}: {
  identity: DevIdentity | null;
  role: Me["role"];
  workspaceId: string | null;
  onToast: (msg: string) => void;
}) {
  const today = React.useMemo(() => todayIso(), []);
  const [range, setRange] = React.useState<RangeKey>("7");
  const [customRange, setCustomRange] = React.useState<{ start: string; end: string }>({
    start: addDaysIso(today, -13),
    end: today,
  });
  const [customOpen, setCustomOpen] = React.useState(false);
  const [draftFrom, setDraftFrom] = React.useState(customRange.start);
  const [draftTo, setDraftTo] = React.useState(customRange.end);

  const [connectionId, setConnectionId] = React.useState<string | null>(null);
  const [adKeys, setAdKeys] = React.useState<string[]>([]);
  const [topSort, setTopSort] = React.useState<"views" | "likes" | "comments">("views");

  const [data, setData] = React.useState<WorkspaceAnalyticsResponse | null>(null);
  const [adNameMap, setAdNameMap] = React.useState<Record<string, string>>({});
  const [loading, setLoading] = React.useState(false);
  const [submittingSync, setSubmittingSync] = React.useState(false);
  const [pollingSync, setPollingSync] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const reqIdRef = React.useRef(0);
  const pollStartedAtRef = React.useRef<number | null>(null);
  const prevWsIdRef = React.useRef<string | null>(workspaceId);

  // 组件卸载时作废在途请求,防止切走页面后仍触发状态更新或完成提示
  React.useEffect(() => {
    return () => {
      reqIdRef.current++;
      pollStartedAtRef.current = null;
    };
  }, []);

  // 切换工作区时重置筛选状态与轮询态,避免跨工作区残留账号 ID 或旧响应回写
  React.useEffect(() => {
    if (prevWsIdRef.current === workspaceId) return;
    prevWsIdRef.current = workspaceId;
    setConnectionId(null);
    setAdKeys([]);
    setData(null);
    setError(null);
    setPollingSync(false);
    pollStartedAtRef.current = null;
  }, [workspaceId]);

  const windowRange = React.useMemo(() => {
    if (range === "custom") return customRange;
    const days = Number(range);
    return { start: addDaysIso(today, -(days - 1)), end: today };
  }, [range, customRange, today]);

  const loadData = React.useCallback(
    async (opts?: { silent?: boolean }) => {
      if (!workspaceId) return;
      const reqId = ++reqIdRef.current;
      if (!opts?.silent) setLoading(true);
      setError(null);
      try {
        const res = await analyticsApi.get(identity, workspaceId, {
          start: windowRange.start,
          end: windowRange.end,
          connectionId,
          adAccountKeys: adKeys.length > 0 ? adKeys : null,
        });
        if (reqId !== reqIdRef.current) return;
        setData(res);
        const inProgress = res.syncInProgress ?? 0;
        if (inProgress > 0) {
          if (pollStartedAtRef.current === null) pollStartedAtRef.current = Date.now();
          setPollingSync(true);
        } else if (pollStartedAtRef.current !== null) {
          pollStartedAtRef.current = null;
          setPollingSync(false);
          onToast("数据同步完成，看板已刷新");
        }
      } catch (err) {
        if (reqId !== reqIdRef.current) return;
        if (!opts?.silent) {
          setError(err instanceof Error ? err.message : "暂时读不到数据看板");
        }
      } finally {
        if (!opts?.silent && reqId === reqIdRef.current) setLoading(false);
      }
    },
    [identity, workspaceId, windowRange.start, windowRange.end, connectionId, adKeys, onToast],
  );

  React.useEffect(() => {
    void loadData();
  }, [loadData]);

  // 后台补拉广告账户真实展示名(仅用于下拉筛选展示,不阻塞主看板)
  React.useEffect(() => {
    if (!workspaceId) {
      setAdNameMap({});
      return;
    }
    let cancelled = false;
    adsApi
      .listForWorkspace(identity, workspaceId)
      .then((res) => {
        if (cancelled) return;
        const map: Record<string, string> = {};
        for (const acc of res.accounts) {
          if (acc.name?.trim()) map[`${acc.platform}:${acc.id}`] = acc.name.trim();
        }
        setAdNameMap(map);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [identity, workspaceId]);

  // 同步进行中时每 3 秒静默轮询刷新数据,全部完成后自动停止(最长兜底 180 秒)
  React.useEffect(() => {
    if (!pollingSync || !workspaceId) return;
    const timer = setInterval(() => {
      const started = pollStartedAtRef.current;
      if (started !== null && Date.now() - started > 180_000) {
        pollStartedAtRef.current = null;
        setPollingSync(false);
        return;
      }
      void loadData({ silent: true });
    }, 3000);
    return () => clearInterval(timer);
  }, [pollingSync, workspaceId, loadData]);

  const handleSync = async () => {
    if (!workspaceId || submittingSync || pollingSync) return;
    setSubmittingSync(true);
    try {
      const res = await analyticsApi.sync(identity, workspaceId);
      const total = res.enqueuedSocial + res.enqueuedAds;
      if (total > 0) {
        onToast(`已提交 ${total} 个账号的数据同步任务，数据将在完成后自动刷新`);
        pollStartedAtRef.current = Date.now();
        setPollingSync(true);
      } else {
        onToast("今天的基准快照已就绪或正在同步中");
        void loadData({ silent: true });
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : "同步任务提交失败");
    } finally {
      setSubmittingSync(false);
    }
  };

  if (!workspaceId) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
        请先选择一个工作区
      </div>
    );
  }

  const socialDaily = data?.social.daily ?? [];
  const adsDaily = data?.ads.daily ?? [];
  const { weekly, fansPts, viewsPts, likesPts, commentsPts, postsPts } =
    bucketSocialPoints(socialDaily);
  const { activePts, spendPts } = bucketAdsPoints(adsDaily);

  const topPosts = [...(data?.social.topPosts ?? [])]
    .sort((a, b) => (b[topSort] ?? -1) - (a[topSort] ?? -1))
    .slice(0, 10);

  const canSync = role !== "viewer";
  const isSyncBusy = submittingSync || pollingSync;
  const syncInProgress = data?.syncInProgress ?? 0;
  const currencies = data?.ads.summary.currencies ?? [];
  const multiCurrencyTip =
    currencies.length > 1
      ? `包含多币种账户(${currencies.join(" / ")}),当前按原数值直接合计`
      : "每天实际广告花费";

  const isWinOverlay =
    typeof window !== "undefined" &&
    (window as { lumiDesktop?: { platform?: string } }).lumiDesktop?.platform === "win32";

  return (
    <div className="h-full overflow-y-auto px-7 pb-12 [scrollbar-gutter:stable]">
      <div className="mx-auto w-full max-w-[1280px]">
        <header
          className={`sticky top-0 z-10 border-b border-border/80 bg-background/95 pt-5 pb-3 backdrop-blur-sm ${
            isWinOverlay ? "pr-[148px]" : ""
          }`}
        >
          <div className="flex min-h-8.5 w-full flex-wrap items-center gap-3">
            <h1 className="mr-auto text-[20px] font-semibold tracking-tight text-foreground">
              数据看板
            </h1>
            <span className="text-xs text-muted-foreground">
              平台数据截至 {formatAsOf(data?.asOf ?? null)}
              {weekly && " · 按周显示"}
            </span>
            {canSync && (
              <Button
                variant="outline"
                size="sm"
                className="h-8 gap-1.5 rounded-lg bg-card text-xs"
                onClick={handleSync}
                disabled={isSyncBusy}
              >
                <RefreshCw className={cn("size-3.5", isSyncBusy && "animate-spin")} />
                {isSyncBusy
                  ? syncInProgress > 0
                    ? `同步中（剩 ${syncInProgress}）…`
                    : "同步中…"
                  : "同步数据"}
              </Button>
            )}
            <div className="inline-flex rounded-lg bg-muted p-0.5">
              {RANGES.map((r) => (
                <button
                  key={r.key}
                  type="button"
                  onClick={() => setRange(r.key)}
                  className={cn(
                    "cursor-pointer rounded-md px-2.5 py-1 text-[13px] transition-colors",
                    range === r.key
                      ? "bg-card font-semibold text-foreground shadow-xs"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {r.label}
                </button>
              ))}
              <Popover open={customOpen} onOpenChange={setCustomOpen}>
                <PopoverTrigger asChild>
                  <button
                    type="button"
                    className={cn(
                      "cursor-pointer rounded-md px-2.5 py-1 text-[13px] transition-colors",
                      range === "custom"
                        ? "bg-card font-semibold text-foreground shadow-xs"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {range === "custom"
                      ? `${formatShortDate(customRange.start)} – ${formatShortDate(customRange.end)}`
                      : "自定义"}
                  </button>
                </PopoverTrigger>
                <PopoverContent align="end" className="w-64 p-3">
                  <div className="grid grid-cols-2 gap-2 text-xs text-muted-foreground">
                    <label className="space-y-1">
                      <span>从</span>
                      <input
                        type="date"
                        max={draftTo}
                        value={draftFrom}
                        onChange={(e) => setDraftFrom(e.target.value)}
                        className="h-8 w-full rounded-lg bg-muted px-2 text-xs text-foreground outline-none"
                      />
                    </label>
                    <label className="space-y-1">
                      <span>到</span>
                      <input
                        type="date"
                        min={draftFrom}
                        max={today}
                        value={draftTo}
                        onChange={(e) => setDraftTo(e.target.value)}
                        className="h-8 w-full rounded-lg bg-muted px-2 text-xs text-foreground outline-none"
                      />
                    </label>
                  </div>
                  <Button
                    size="sm"
                    className="mt-3 w-full"
                    onClick={() => {
                      if (draftFrom && draftTo && draftFrom <= draftTo) {
                        setCustomRange({ start: draftFrom, end: draftTo });
                        setRange("custom");
                        setCustomOpen(false);
                      }
                    }}
                  >
                    应用区间
                  </Button>
                </PopoverContent>
              </Popover>
            </div>
          </div>
        </header>

        {error && (
          <div className="mt-4 rounded-lg bg-[var(--status-err-bg)] px-4 py-2.5 text-sm text-[var(--status-err-fg)]">
            {error}
          </div>
        )}

        <div className={cn("space-y-7 pt-5 transition-opacity", loading && "opacity-60")}>
          {/* 账号板块 */}
          <Section
            title="账号"
            right={
              <FilterPopover
                allLabel="全部账号"
                value={connectionId}
                onChange={setConnectionId}
                options={(data?.accounts ?? []).map((a) => {
                  const platLabel =
                    PLATFORM_SERIES.find((p) => p.key === a.platform.toLowerCase())?.label ??
                    a.platform;
                  return {
                    id: a.connectionId,
                    label:
                      a.alias ||
                      a.displayName ||
                      (a.username ? `@${a.username}` : "") ||
                      a.connectionId.slice(-8),
                    sub: platLabel,
                    platform: a.platform,
                  };
                })}
              />
            }
          >
            <Card className="flex flex-col gap-2 rounded-xl border-border/80 bg-card py-3 shadow-sm">
              <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 px-6 py-0">
                <h3 className="text-sm font-semibold">爆款内容</h3>
                <fieldset
                  aria-label="排序指标"
                  className="inline-flex rounded-lg border-0 bg-muted p-0.5 text-xs"
                >
                  {(
                    [
                      ["views", "播放"],
                      ["likes", "点赞"],
                      ["comments", "评论"],
                    ] as const
                  ).map(([k, label]) => (
                    <button
                      key={k}
                      type="button"
                      aria-pressed={topSort === k}
                      onClick={() => setTopSort(k)}
                      className={cn(
                        "cursor-pointer rounded-md px-2 py-0.5 transition-colors",
                        topSort === k
                          ? "bg-card font-medium text-foreground shadow-xs"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {label}
                    </button>
                  ))}
                </fieldset>
              </CardHeader>
              <CardContent className="px-6 py-0">
                {topPosts.length === 0 ? (
                  <p className="py-3 text-center text-[13px] text-muted-foreground">
                    该时间段暂无已回读的发布内容
                  </p>
                ) : (
                  <ol
                    className={cn(
                      "gap-x-12 text-[13px] tabular-nums",
                      topPosts.length > 3 &&
                        "lg:columns-2 lg:[column-rule:1px_solid_var(--border)]",
                    )}
                  >
                    {topPosts.map((post, i) => (
                      <li
                        key={`${post.connectionId}-${post.postId}`}
                        title={`${post.title} · ${post.platform} · ${post.publishedDate}`}
                        className="flex h-[58px] break-inside-avoid items-center gap-3"
                      >
                        <span className="w-4 shrink-0 text-xs text-muted-foreground">{i + 1}</span>
                        <span className="flex h-9 w-7 shrink-0 items-center justify-center overflow-hidden rounded-md bg-muted shadow-2xs">
                          {post.thumbnail ? (
                            <img
                              src={post.thumbnail}
                              alt=""
                              className="h-full w-full object-cover"
                              loading="lazy"
                            />
                          ) : (
                            <PlatformIcon
                              platform={post.platform}
                              className="size-3.5 text-muted-foreground"
                            />
                          )}
                        </span>
                        {/^https?:\/\//i.test(post.url) ? (
                          <a
                            href={post.url}
                            target="_blank"
                            rel="noreferrer"
                            className="min-w-0 flex-1 truncate hover:underline"
                          >
                            {post.title}
                          </a>
                        ) : (
                          <span className="min-w-0 flex-1 truncate">{post.title}</span>
                        )}
                        <span className="font-medium">
                          {post[topSort] != null ? num(post[topSort]) : "—"}
                        </span>
                      </li>
                    ))}
                  </ol>
                )}
              </CardContent>
            </Card>

            <div className="grid gap-3.5 lg:grid-cols-2">
              <MetricCard
                title="粉丝数"
                value={data?.social.summary.fans != null ? num(data.social.summary.fans) : "—"}
                side={
                  data?.social.summary.fansGain != null ? (
                    <span
                      className={cn(
                        "rounded-full px-2 py-px text-xs font-semibold tabular-nums",
                        data.social.summary.fansGain > 0
                          ? "bg-[var(--status-ok-bg)] text-[var(--status-ok-fg)]"
                          : data.social.summary.fansGain < 0
                            ? "bg-[var(--status-err-bg)] text-[var(--status-err-fg)]"
                            : "bg-muted text-muted-foreground",
                      )}
                    >
                      {data.social.summary.fansGain > 0
                        ? `+${num(data.social.summary.fansGain)}`
                        : num(data.social.summary.fansGain)}
                    </span>
                  ) : null
                }
                tip="大数字为区间内最新回读的粉丝总数，绿色为期间净增"
              >
                <SimpleLineChart
                  points={fansPts}
                  dataKey="fans"
                  label="粉丝总数"
                  zeroBase={false}
                  extraTip={{ key: "added", label: weekly ? "当周新增" : "当天新增" }}
                />
              </MetricCard>
              <MetricCard
                title="播放量"
                value={
                  data?.social.summary.views != null ? compact(data.social.summary.views) : "—"
                }
                side={
                  <Delta
                    cur={data?.social.summary.views ?? null}
                    prev={data?.social.prevSummary.views ?? null}
                  />
                }
                tip="每日定时快照差分算出的新增播放；未拍到完整双日快照的日期留断点"
              >
                <SimpleLineChart points={viewsPts} dataKey="views" label="新增播放" />
              </MetricCard>
            </div>

            <div className="grid gap-3.5 lg:grid-cols-3">
              <MetricCard
                title="发布量"
                value={`${num(data?.social.summary.postsTotal ?? 0)} 条`}
                side={
                  <Delta
                    cur={data?.social.summary.postsTotal ?? 0}
                    prev={data?.social.prevSummary.postsTotal ?? 0}
                  />
                }
                tip="一条内容发到多个平台分别计条数"
              >
                <StackedBarChart points={postsPts} series={PLATFORM_SERIES} height={150} />
              </MetricCard>
              <MetricCard
                title="点赞量"
                value={
                  data?.social.summary.likes != null ? compact(data.social.summary.likes) : "—"
                }
                side={
                  <Delta
                    cur={data?.social.summary.likes ?? null}
                    prev={data?.social.prevSummary.likes ?? null}
                  />
                }
              >
                <SimpleLineChart points={likesPts} dataKey="likes" label="新增点赞" height={150} />
              </MetricCard>
              <MetricCard
                title="评论量"
                value={
                  data?.social.summary.comments != null ? num(data.social.summary.comments) : "—"
                }
                side={
                  <Delta
                    cur={data?.social.summary.comments ?? null}
                    prev={data?.social.prevSummary.comments ?? null}
                  />
                }
              >
                <SimpleLineChart
                  points={commentsPts}
                  dataKey="comments"
                  label="新增评论"
                  height={150}
                />
              </MetricCard>
            </div>
          </Section>

          {/* 广告板块 */}
          <Section
            title="广告"
            right={
              <FilterPopover
                multiple
                allLabel="全部广告账户"
                value={adKeys}
                onChange={setAdKeys}
                options={(data?.adAccounts ?? []).map((a) => {
                  const key = `${a.platform}:${a.adAccountId}`;
                  return {
                    id: key,
                    label: a.alias || adNameMap[key] || a.adAccountId,
                    sub: a.platform === "meta" ? "Meta" : "TikTok",
                  };
                })}
              />
            }
          >
            <div className="grid gap-3.5 lg:grid-cols-2">
              <MetricCard
                title="在投广告数"
                value={
                  data?.ads.summary.activeToday != null ? `${data.ads.summary.activeToday} 组` : "—"
                }
                side={
                  data?.ads.summary.activeToday != null ? (
                    <span className="text-xs text-muted-foreground">最新在投</span>
                  ) : null
                }
                tip="历史日期统计当日有消耗或曝光的广告组数，当天为实时开启中的广告组数"
              >
                <SimpleBarChart points={activePts} dataKey="active" label="在投广告组" />
              </MetricCard>
              <MetricCard
                title="投放金额"
                value={data?.ads.hasData ? money(data.ads.summary.spendTotal) : "—"}
                side={
                  <Delta
                    cur={data?.ads.hasData ? data.ads.summary.spendTotal : null}
                    prev={data?.ads.hasData ? data.ads.prevSummary.spendTotal : null}
                  />
                }
                tip={multiCurrencyTip}
              >
                <StackedBarChart points={spendPts} series={AD_PLATFORM_SERIES} fmt={money} />
              </MetricCard>
            </div>
          </Section>
        </div>
      </div>
    </div>
  );
}
