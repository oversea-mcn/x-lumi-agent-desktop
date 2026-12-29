import { AlertTriangle, Loader2, Plus, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Line, LineChart, ResponsiveContainer, Tooltip, XAxis } from "recharts";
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
import { Switch } from "@/components/ui/switch";
import {
  type AdAccountIssue,
  type AdDeliveryPauseReason,
  type AdItem,
  type AdPlatformHealth,
  adsApi,
  type Caller,
  type Me,
  type WorkspaceAdDailySpendResult,
  type WorkspaceAdsResult,
} from "@/lib/api";

const MIN_DAILY_BUDGET = 5;

const TABLE_CLASS =
  "w-full text-left text-xs [&_th]:font-medium [&_th]:text-muted-foreground [&_th]:bg-muted/40 [&_th]:whitespace-nowrap [&_th]:px-3 [&_td]:px-3 [&_th]:py-3 [&_td]:py-3 [&_tr]:border-b [&_tr]:border-border/50 [&_tbody_tr:last-child]:border-b-0";

const AD_COLUMNS = {
  name: "广告",
  adsetName: "所属广告组",
  objective: "投放目标",
  enabled: "状态",
  dailyBudget: "日预算",
  spend: "花费",
  impressions: "展示",
  clicks: "链接点击",
  orders: "转化",
  roas: "回报",
} as const;

type AdColumn = keyof typeof AD_COLUMNS;

function effectiveBudget(item: Pick<AdItem, "budgetMode" | "dailyBudget" | "lifetimeBudget">) {
  if (item.budgetMode === "lifetime") return item.lifetimeBudget ?? 0;
  if (item.budgetMode === "campaign") {
    return item.dailyBudget > 0 ? item.dailyBudget : (item.lifetimeBudget ?? 0);
  }
  return item.dailyBudget;
}

function objectiveDisplayLabel(raw: string): string {
  const upper = raw.toUpperCase();
  if (upper.includes("SALE") || upper.includes("CONVERSION")) return "购买转化";
  if (upper.includes("LEAD")) return "潜在客户";
  if (upper.includes("TRAFFIC")) return "访问量";
  if (upper.includes("AWARENESS") || upper.includes("REACH")) return "品牌认知";
  if (upper.includes("ENGAGEMENT") || upper.includes("VIDEO")) return "互动播放";
  if (upper.includes("APP")) return "应用推广";
  return raw || "—";
}

function deliveryPauseLabel(reason: AdDeliveryPauseReason): string {
  switch (reason) {
    case "spend_cap_reached":
      return "已达账户花费上限，已停投";
    case "account_inactive":
      return "账户已停用，已停投";
    case "parent_paused":
      return "所属广告组或系列已暂停";
    case "pending_review":
      return "审核中，暂未投放";
    case "disapproved":
      return "未通过审核";
  }
}

function currencySymbol(currency: string): string {
  switch (currency.toUpperCase()) {
    case "USD":
      return "$";
    case "EUR":
      return "€";
    case "GBP":
      return "£";
    case "JPY":
    case "CNY":
      return "¥";
    default:
      return `${currency.toUpperCase()} `;
  }
}

function formatMoney(amount: number, currency: string): string {
  const sym = currencySymbol(currency);
  const text = amount.toLocaleString("en-US", { maximumFractionDigits: 2 });
  return `${sym}${text}`;
}

function formatConfirmBudget(item: AdItem): string {
  if (item.budgetMode === "lifetime") {
    return item.lifetimeBudget && item.lifetimeBudget > 0
      ? `总预算 ${formatMoney(item.lifetimeBudget, item.currency)}`
      : "总预算";
  }
  if (item.budgetMode === "campaign") {
    if (item.dailyBudget > 0) return `系列共用 ${formatMoney(item.dailyBudget, item.currency)}/日`;
    if (item.lifetimeBudget && item.lifetimeBudget > 0) {
      return `系列总预算 ${formatMoney(item.lifetimeBudget, item.currency)}`;
    }
    return "系列共用";
  }
  return `${formatMoney(item.dailyBudget, item.currency)}/日`;
}

function platformShortLabel(platform: AdItem["platform"]): string {
  return platform === "meta" ? "Meta" : "TikTok";
}

function platformFullLabel(platform: AdItem["platform"]): string {
  return platform === "meta" ? "Meta 广告" : "TikTok 广告";
}

function adKey(a: Pick<AdItem, "platform" | "accountId" | "id">): string {
  return `${a.platform}:${a.accountId}:${a.id}`;
}

function adGroupKey(a: Pick<AdItem, "platform" | "accountId" | "adsetId">): string {
  return `${a.platform}:${a.accountId}:${a.adsetId}`;
}

function Stat({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="soft-card px-4 py-3">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-1 text-xl font-semibold tabular-nums">{value}</div>
      {note && <div className="mt-0.5 text-[11px] text-muted-foreground">{note}</div>}
    </div>
  );
}

export interface AdsPaneProps {
  identity: Caller;
  role: Me["role"];
  workspaceId: string;
  onGoAccounts: () => void;
  onCreateAd?: (prompt: string) => void;
  onToast: (message: string) => void;
  onFlaggedCountChange?: (count: number) => void;
}

export function AdsPane({
  identity,
  role,
  workspaceId,
  onGoAccounts,
  onCreateAd,
  onToast,
  onFlaggedCountChange,
}: AdsPaneProps) {
  const canManage = role !== "viewer";
  const [data, setData] = useState<WorkspaceAdsResult | null>(null);
  const [dailyData, setDailyData] = useState<WorkspaceAdDailySpendResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [dailyLoading, setDailyLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [dailyError, setDailyError] = useState<string | null>(null);
  const [busyKeys, setBusyKeys] = useState<Record<string, boolean>>({});
  const [confirmEnable, setConfirmEnable] = useState<AdItem | null>(null);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<{ key: AdColumn; desc: boolean }>({
    key: "spend",
    desc: true,
  });

  const adsReqIdRef = useRef(0);
  const dailyReqIdRef = useRef(0);
  const workspaceIdRef = useRef(workspaceId);
  workspaceIdRef.current = workspaceId;
  // 按 token 跟踪并发锁，防止 A→B→A 切工作区时旧请求 finally 误释放新请求锁
  const inFlightKeysRef = useRef<Map<string, symbol>>(new Map());
  const budgetCanceledRef = useRef<WeakSet<HTMLInputElement>>(new WeakSet());

  const loadAds = useCallback(async () => {
    const reqId = ++adsReqIdRef.current;
    const targetWsId = workspaceId;
    setLoading(true);
    setLoadError(null);
    try {
      const res = await adsApi.listAds(identity, targetWsId, "7d");
      if (reqId !== adsReqIdRef.current || workspaceIdRef.current !== targetWsId) return;
      setData(res);
    } catch (err) {
      if (reqId !== adsReqIdRef.current || workspaceIdRef.current !== targetWsId) return;
      const msg = err instanceof Error ? err.message : "读取广告数据失败";
      setLoadError(msg);
      onToast(msg);
    } finally {
      if (reqId === adsReqIdRef.current && workspaceIdRef.current === targetWsId) {
        setLoading(false);
      }
    }
  }, [identity, workspaceId, onToast]);

  const loadDailySpend = useCallback(async () => {
    const reqId = ++dailyReqIdRef.current;
    const targetWsId = workspaceId;
    setDailyLoading(true);
    setDailyError(null);
    try {
      const res = await adsApi.listDailySpend(identity, targetWsId, 7);
      if (reqId !== dailyReqIdRef.current || workspaceIdRef.current !== targetWsId) return;
      setDailyData(res);
    } catch (err) {
      if (reqId !== dailyReqIdRef.current || workspaceIdRef.current !== targetWsId) return;
      setDailyData(null);
      setDailyError(err instanceof Error ? err.message : "读取近 7 天花费失败");
    } finally {
      if (reqId === dailyReqIdRef.current && workspaceIdRef.current === targetWsId) {
        setDailyLoading(false);
      }
    }
  }, [identity, workspaceId]);

  const prevWorkspaceIdRef = useRef(workspaceId);
  useEffect(() => {
    if (prevWorkspaceIdRef.current !== workspaceId) {
      prevWorkspaceIdRef.current = workspaceId;
      setData(null);
      setDailyData(null);
      setLoadError(null);
      setDailyError(null);
      inFlightKeysRef.current.clear();
      setBusyKeys({});
      setConfirmEnable(null);
      setQuery("");
    }
    void loadAds();
    void loadDailySpend();
  }, [workspaceId, loadAds, loadDailySpend]);

  const ads = data?.ads ?? [];
  const boundAccounts = data?.boundAccounts ?? [];
  const accountIssues: AdAccountIssue[] = data?.accountIssues ?? [];

  const flaggedCount = useMemo(() => ads.filter((a) => a.enabled && Boolean(a.flag)).length, [ads]);
  useEffect(() => {
    onFlaggedCountChange?.(flaggedCount);
  }, [flaggedCount, onFlaggedCountChange]);

  const sharedGroupCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const a of ads) {
      if (!a.adsetId) continue;
      const gk = adGroupKey(a);
      counts.set(gk, (counts.get(gk) ?? 0) + 1);
    }
    return counts;
  }, [ads]);

  const platformAlerts = useMemo(() => {
    const activePlatforms = data?.platforms;
    if (!activePlatforms) return [];
    const list: AdPlatformHealth[] = [activePlatforms.meta, activePlatforms.tiktok];
    return list.filter(
      (p) =>
        p.status === "reauth_required" ||
        p.status === "error" ||
        (p.status === "disconnected" && Boolean(p.error)),
    );
  }, [data]);

  const dailyHasPlatformIssue = useMemo(() => {
    if (!dailyData?.platforms) return false;
    return [dailyData.platforms.meta, dailyData.platforms.tiktok].some(
      (p) =>
        p.status === "reauth_required" ||
        p.status === "error" ||
        (p.status === "disconnected" && Boolean(p.error)),
    );
  }, [dailyData]);

  const executeSetStatus = async (item: AdItem, nextEnabled: boolean) => {
    const targetWsId = workspaceId;
    const key = adKey(item);
    if (inFlightKeysRef.current.has(key)) return;
    const token = Symbol(key);
    inFlightKeysRef.current.set(key, token);
    setBusyKeys((prev) => ({ ...prev, [key]: true }));
    try {
      await adsApi.setAdStatus(
        identity,
        targetWsId,
        item.platform,
        item.accountId,
        item.id,
        nextEnabled,
      );
      if (workspaceIdRef.current !== targetWsId) return;
      onToast(nextEnabled ? `已开启「${item.name}」` : `已关停「${item.name}」`);
      await loadAds();
    } catch (err) {
      if (workspaceIdRef.current !== targetWsId) return;
      onToast(err instanceof Error ? err.message : "更新广告状态失败");
    } finally {
      if (inFlightKeysRef.current.get(key) === token) {
        inFlightKeysRef.current.delete(key);
        if (workspaceIdRef.current === targetWsId) {
          setBusyKeys((prev) => ({ ...prev, [key]: false }));
        }
      }
    }
  };

  const handleToggle = (item: AdItem) => {
    if (!canManage) return;
    if (item.enabled) {
      void executeSetStatus(item, false);
    } else {
      setConfirmEnable(item);
    }
  };

  const handleBudgetBlur = async (item: AdItem, inputEl: HTMLInputElement) => {
    if (budgetCanceledRef.current.has(inputEl)) {
      budgetCanceledRef.current.delete(inputEl);
      inputEl.value = String(item.dailyBudget);
      return;
    }
    if (!canManage || !item.adsetId) {
      inputEl.value = String(item.dailyBudget);
      return;
    }
    const trimmed = inputEl.value.trim();
    const raw = Number(trimmed);
    if (!trimmed || !Number.isFinite(raw)) {
      onToast("请输入有效的日预算数字");
      inputEl.value = String(item.dailyBudget);
      return;
    }
    const nextBudget = Math.round(raw * 100) / 100;
    if (nextBudget < MIN_DAILY_BUDGET) {
      onToast(`日预算不能低于 ${formatMoney(MIN_DAILY_BUDGET, item.currency)}`);
      inputEl.value = String(item.dailyBudget);
      return;
    }
    if (nextBudget === item.dailyBudget) {
      inputEl.value = String(item.dailyBudget);
      return;
    }

    const targetWsId = workspaceId;
    const groupKey = adGroupKey(item);
    const budgetLockKey = `budget:${groupKey}`;
    if (inFlightKeysRef.current.has(budgetLockKey)) {
      inputEl.value = String(item.dailyBudget);
      return;
    }
    const token = Symbol(budgetLockKey);
    inFlightKeysRef.current.set(budgetLockKey, token);
    setBusyKeys((prev) => ({ ...prev, [budgetLockKey]: true }));
    try {
      await adsApi.updateAdSetBudget(
        identity,
        targetWsId,
        item.platform,
        item.accountId,
        item.adsetId,
        nextBudget,
      );
      if (workspaceIdRef.current !== targetWsId) return;
      // 先同步更新本地状态中同广告组所有广告的日预算，防止后续刷新失败导致各行失步
      setData((prev) =>
        prev
          ? {
              ...prev,
              ads: prev.ads.map((row) =>
                adGroupKey(row) === groupKey ? { ...row, dailyBudget: nextBudget } : row,
              ),
            }
          : prev,
      );
      onToast(`已将「${item.adsetName}」日预算调整为 ${formatMoney(nextBudget, item.currency)}`);
      await loadAds();
    } catch (err) {
      if (workspaceIdRef.current !== targetWsId) return;
      inputEl.value = String(item.dailyBudget);
      onToast(err instanceof Error ? err.message : "调整日预算失败");
    } finally {
      if (inFlightKeysRef.current.get(budgetLockKey) === token) {
        inFlightKeysRef.current.delete(budgetLockKey);
        if (workspaceIdRef.current === targetWsId) {
          setBusyKeys((prev) => ({ ...prev, [budgetLockKey]: false }));
        }
      }
    }
  };

  const handleCreateAd = () => {
    if (!onCreateAd) return;
    const first = boundAccounts[0];
    const acctHint = first
      ? `广告账户 ${platformShortLabel(first.platform)}（${first.accountName}）`
      : "当前绑定的广告账户";
    const budgetHint = formatMoney(30, first?.currency ?? "USD");
    onCreateAd(
      `帮我创建一组新广告：目标购买转化，${acctHint}，每日预算 ${budgetHint}，先帮我挑一条表现最好的素材并出投放方案`,
    );
    onToast("已预填广告创建指令，可按需补充预算或素材后直接发送");
  };

  const handleRefreshAll = () => {
    void loadAds();
    void loadDailySpend();
  };

  const normalizedQuery = query.trim().toLowerCase();
  const rows = useMemo(() => {
    return [...ads]
      .filter((a) => {
        if (!normalizedQuery) return true;
        return [
          a.name,
          a.adsetName,
          a.campaignName,
          a.accountName,
          platformShortLabel(a.platform),
          objectiveDisplayLabel(a.objective),
        ].some((text) => text.toLowerCase().includes(normalizedQuery));
      })
      .sort((a, b) => {
        const key = sort.key;
        let diff = 0;
        if (key === "name" || key === "adsetName") {
          diff = a[key].localeCompare(b[key], "zh");
        } else if (key === "objective") {
          diff = objectiveDisplayLabel(a.objective).localeCompare(
            objectiveDisplayLabel(b.objective),
            "zh",
          );
        } else if (key === "enabled") {
          diff = Number(a.enabled) - Number(b.enabled);
        } else if (key === "dailyBudget") {
          diff = effectiveBudget(a) - effectiveBudget(b);
        } else {
          diff = Number(a[key]) - Number(b[key]);
        }
        return sort.desc ? -diff : diff;
      });
  }, [ads, normalizedQuery, sort]);

  // 顶部 4 张 KPI 指标汇总
  const kpi = useMemo(() => {
    const totalSpend = ads.reduce((sum, a) => sum + a.spend, 0);
    const totalImpressions = ads.reduce((sum, a) => sum + a.impressions, 0);
    const totalClicks = ads.reduce((sum, a) => sum + a.clicks, 0);
    const cpm = totalImpressions > 0 ? (totalSpend * 1000) / totalImpressions : 0;
    const currencies = [
      ...new Set(ads.map((a) => a.currency?.trim().toUpperCase()).filter(Boolean)),
    ];
    const isMultiCurrency = currencies.length > 1;
    const currency = !isMultiCurrency && currencies[0] ? currencies[0] : "USD";
    return {
      totalSpend,
      totalImpressions,
      totalClicks,
      cpm,
      currencies,
      isMultiCurrency,
      currency,
    };
  }, [ads]);

  const chartCurrency =
    dailyData && !dailyData.isMultiCurrency && dailyData.currencies[0]
      ? dailyData.currencies[0]
      : kpi.currency;

  const isUnbound = data !== null && data.boundAccountCount === 0;

  if (loading && data === null) {
    return (
      <div
        data-testid="ads-pane"
        className="soft-card flex items-center justify-center gap-2 py-16 text-xs text-muted-foreground"
      >
        <Loader2 className="size-4 animate-spin" />
        正在读取广告数据…
      </div>
    );
  }

  if (data === null && loadError) {
    return (
      <div
        data-testid="ads-pane"
        className="soft-card flex flex-col items-center justify-center gap-3 px-6 py-14 text-center"
      >
        <AlertTriangle className="size-5 text-[var(--status-warn-fg)]" />
        <p className="text-sm font-medium text-foreground">暂时没读到广告数据</p>
        <p className="text-xs text-muted-foreground">{loadError}</p>
        <Button size="sm" variant="outline" onClick={handleRefreshAll} data-testid="ads-retry-btn">
          <RefreshCw className="size-3.5" />
          重试
        </Button>
      </div>
    );
  }

  if (isUnbound) {
    return (
      <div data-testid="ads-pane" className="space-y-4">
        <div
          data-testid="ads-empty-unbound"
          className="soft-card flex flex-col items-center justify-center gap-3 px-6 py-14 text-center"
        >
          <p className="text-sm font-medium text-foreground">当前工作区还没有启用的广告账户</p>
          <p className="text-xs text-muted-foreground">
            先到账号页绑定 Meta 或 TikTok 广告账户，这里就会同步显示广告花费趋势与投放列表。
          </p>
          {canManage && (
            <Button size="sm" onClick={onGoAccounts}>
              去绑定广告账户
            </Button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4" data-testid="ads-pane">
      {/* 平台授权异常 / 错误提示条（仅异常时显示） */}
      {platformAlerts.map((p) => (
        <div
          key={p.platform}
          role="alert"
          data-testid={`ads-platform-alert-${p.platform}`}
          className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-[var(--status-warn-bg)] px-4 py-3 text-xs text-[var(--status-warn-fg)]"
        >
          <div className="flex items-center gap-2">
            <AlertTriangle className="size-4 shrink-0" />
            <span>
              {p.status === "reauth_required"
                ? (p.error ?? `${platformFullLabel(p.platform)}授权已失效，当前无法同步该平台数据`)
                : (p.error ?? `暂时没读到${platformFullLabel(p.platform)}数据`)}
            </span>
          </div>
          {canManage && (p.status === "reauth_required" || p.status === "disconnected") && (
            <Button size="sm" variant="outline" onClick={onGoAccounts} className="h-7 text-xs">
              {p.status === "disconnected" ? "去账号页授权" : "去账号页重新授权"}
            </Button>
          )}
        </div>
      ))}

      {/* 账户级停投提示（如达到账户花费上限 / 账户停用） */}
      {accountIssues.map((issue) => (
        <div
          key={`${issue.platform}:${issue.accountId}:${issue.reason}`}
          role="alert"
          data-testid={`ads-account-issue-${issue.accountId}`}
          className="flex flex-wrap items-center gap-2 rounded-2xl bg-[var(--status-warn-bg)] px-4 py-3 text-xs text-[var(--status-warn-fg)]"
        >
          <AlertTriangle className="size-4 shrink-0" />
          <span>{issue.message}</span>
        </div>
      ))}

      {/* 顶部 4 张 KPI 概览卡 */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="ads-kpi-cards">
        <Stat
          label="广告花费"
          value={kpi.isMultiCurrency ? "多币种" : formatMoney(kpi.totalSpend, kpi.currency)}
          note={kpi.isMultiCurrency ? `含 ${kpi.currencies.join(" / ")}，请按账户查看` : undefined}
        />
        <Stat label="展示次数" value={kpi.totalImpressions.toLocaleString()} />
        <Stat label="链接点击次数" value={kpi.totalClicks.toLocaleString()} />
        <Stat
          label="每千次展示费用"
          value={kpi.isMultiCurrency ? "—" : formatMoney(kpi.cpm, kpi.currency)}
        />
      </div>

      {/* 近 7 天花费折线图 */}
      <section className="soft-card px-4 py-3" data-testid="ads-daily-spend-card">
        <div className="mb-2 flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">近 7 天花费</h2>
          {dailyData?.partialError && (
            <span className="text-[11px] text-muted-foreground">部分平台暂未同步</span>
          )}
        </div>
        {dailyLoading && dailyData === null ? (
          <div className="flex h-28 items-center justify-center gap-2 text-xs text-muted-foreground">
            <Loader2 className="size-3.5 animate-spin" />
            正在读取近 7 天花费…
          </div>
        ) : dailyError ? (
          <div className="flex h-28 items-center justify-center gap-2 text-xs text-muted-foreground">
            <span>{dailyError}</span>
            <button
              type="button"
              onClick={() => void loadDailySpend()}
              className="cursor-pointer font-medium text-foreground underline"
            >
              重试
            </button>
          </div>
        ) : dailyData?.isMultiCurrency ? (
          <div className="flex h-28 items-center justify-center text-xs text-muted-foreground">
            当前工作区含多币种账户（{dailyData.currencies.join(" / ")}），暂不合并绘制花费曲线
          </div>
        ) : dailyData && dailyData.daily.length > 0 ? (
          <div className="h-28 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={dailyData.daily} margin={{ top: 5, right: 20, bottom: 0, left: 20 }}>
                <XAxis
                  dataKey="day"
                  tickLine={false}
                  axisLine={false}
                  tick={{ fontSize: 12, fill: "var(--muted-foreground)" }}
                />
                <Tooltip
                  cursor={{ stroke: "var(--border)", strokeWidth: 1 }}
                  content={({ active, payload, label }) => {
                    if (!active || !payload?.length) return null;
                    const spendVal = Number(payload[0]?.value ?? 0);
                    return (
                      <div className="rounded-lg border border-border bg-popover px-3 py-1.5 text-xs text-popover-foreground shadow-md">
                        <div className="font-medium">{String(label)}</div>
                        <div className="mt-0.5 flex items-center justify-between gap-4">
                          <span className="text-muted-foreground">花费</span>
                          <span className="font-mono font-semibold tabular-nums">
                            {formatMoney(spendVal, chartCurrency)}
                          </span>
                        </div>
                      </div>
                    );
                  }}
                />
                <Line
                  dataKey="spend"
                  stroke="var(--chart-1)"
                  strokeWidth={2.5}
                  dot={false}
                  activeDot={{
                    r: 4,
                    fill: "var(--card)",
                    stroke: "var(--chart-1)",
                    strokeWidth: 2,
                  }}
                  isAnimationActive={false}
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
        ) : (
          <div className="flex h-28 items-center justify-center text-xs text-muted-foreground">
            {dailyHasPlatformIssue
              ? "暂无法读取近 7 天花费，请检查上方授权或稍后重试"
              : "暂无近 7 天花费记录"}
          </div>
        )}
      </section>

      {/* 广告列表标题栏 */}
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="mr-auto text-sm font-semibold">广告列表</h2>
        <button
          type="button"
          onClick={handleRefreshAll}
          disabled={loading || dailyLoading}
          aria-label="刷新广告数据"
          title="刷新广告数据"
          className="inline-flex size-8 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
        >
          <RefreshCw className={`size-3.5 ${loading || dailyLoading ? "animate-spin" : ""}`} />
        </button>
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          aria-label="搜索广告、广告组或账号"
          placeholder="搜索广告、广告组或账号"
          className="h-8 w-52 rounded-full bg-card px-3.5 text-xs"
        />
        {canManage && onCreateAd && (
          <Button
            size="xs"
            onClick={handleCreateAd}
            data-testid="ads-create-btn"
            className="h-8 rounded-full bg-foreground px-3.5 text-xs text-background hover:bg-foreground/90"
          >
            <Plus className="size-3.5" />
            创建广告
          </Button>
        )}
      </div>

      {/* 广告列表表格（10 列，对齐原型） */}
      <div className="soft-card overflow-x-auto" data-testid="ads-table-card">
        <table className={TABLE_CLASS} data-testid="ads-table">
          <thead>
            <tr>
              {(Object.keys(AD_COLUMNS) as AdColumn[]).map((key) => (
                <th
                  key={key}
                  aria-sort={sort.key === key ? (sort.desc ? "descending" : "ascending") : "none"}
                >
                  <button
                    type="button"
                    onClick={() =>
                      setSort({
                        key,
                        desc: sort.key === key ? !sort.desc : key !== "name" && key !== "adsetName",
                      })
                    }
                    className="cursor-pointer transition-colors hover:text-foreground"
                  >
                    {AD_COLUMNS[key]}{" "}
                    <span aria-hidden="true">
                      {sort.key === key ? (sort.desc ? "↓" : "↑") : "↕"}
                    </span>
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((a) => {
              const rowKey = adKey(a);
              const statusBusy = Boolean(busyKeys[rowKey]);
              const budgetBusy = Boolean(busyKeys[`budget:${adGroupKey(a)}`]);
              const isSharedAdset =
                Boolean(a.adsetId) && (sharedGroupCounts.get(adGroupKey(a)) ?? 0) > 1;
              return (
                <tr key={rowKey} data-testid={`ads-row-${a.id}`}>
                  <td className="min-w-36">
                    <strong className="font-semibold text-foreground">{a.name}</strong>
                    <div className="text-muted-foreground">
                      {platformShortLabel(a.platform)} · {a.accountName}
                    </div>
                    {a.deliveryPauseReason && (
                      <div className="mt-0.5 text-[11px] text-[var(--status-warn-fg)]">
                        {deliveryPauseLabel(a.deliveryPauseReason)}
                      </div>
                    )}
                    {a.flag && (
                      <div className="mt-0.5 text-[11px] text-[var(--status-err-fg)]">{a.flag}</div>
                    )}
                  </td>
                  <td className="whitespace-nowrap text-foreground">{a.adsetName}</td>
                  <td className="whitespace-nowrap text-foreground">
                    {objectiveDisplayLabel(a.objective)}
                  </td>
                  <td>
                    <Switch
                      aria-label={`${a.name} 投放开关`}
                      checked={a.enabled}
                      disabled={!canManage || statusBusy}
                      onCheckedChange={() => handleToggle(a)}
                      className="data-[state=checked]:bg-foreground"
                      data-testid={`ads-switch-${a.id}`}
                    />
                  </td>
                  <td>
                    {a.budgetMode === "campaign" ? (
                      <div className="tabular-nums">
                        <div>
                          {a.dailyBudget > 0
                            ? formatMoney(a.dailyBudget, a.currency)
                            : a.lifetimeBudget && a.lifetimeBudget > 0
                              ? formatMoney(a.lifetimeBudget, a.currency)
                              : "—"}
                        </div>
                        <div className="mt-1 whitespace-nowrap text-[11px] text-muted-foreground">
                          系列共用
                        </div>
                      </div>
                    ) : a.budgetMode === "lifetime" ? (
                      <div className="tabular-nums">
                        <div>
                          {a.lifetimeBudget && a.lifetimeBudget > 0
                            ? formatMoney(a.lifetimeBudget, a.currency)
                            : "—"}
                        </div>
                        <div className="mt-1 whitespace-nowrap text-[11px] text-muted-foreground">
                          总预算
                        </div>
                      </div>
                    ) : (
                      <>
                        <label className="inline-flex items-center gap-1 tabular-nums">
                          <span>{currencySymbol(a.currency)}</span>
                          <input
                            key={`${a.adsetId}:${a.dailyBudget}`}
                            aria-label={`${a.name} 日预算`}
                            className="w-20 rounded border border-border bg-background p-1 tabular-nums [appearance:textfield] disabled:opacity-50 [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                            type="number"
                            step="any"
                            min={MIN_DAILY_BUDGET}
                            defaultValue={a.dailyBudget}
                            disabled={!canManage || !a.adsetId || budgetBusy}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                e.currentTarget.blur();
                              } else if (e.key === "Escape") {
                                budgetCanceledRef.current.add(e.currentTarget);
                                e.currentTarget.value = String(a.dailyBudget);
                                e.currentTarget.blur();
                              }
                            }}
                            onBlur={(e) => void handleBudgetBlur(a, e.currentTarget)}
                            data-testid={`ads-budget-input-${a.id}`}
                          />
                        </label>
                        {isSharedAdset && (
                          <div className="mt-1 whitespace-nowrap text-[11px] text-muted-foreground">
                            广告组共用
                          </div>
                        )}
                      </>
                    )}
                  </td>
                  <td className="tabular-nums">{formatMoney(a.spend, a.currency)}</td>
                  <td className="tabular-nums">{a.impressions.toLocaleString()}</td>
                  <td className="tabular-nums">{a.clicks.toLocaleString()}</td>
                  <td className="tabular-nums">{a.orders}</td>
                  <td className="tabular-nums">{a.roas.toFixed(1)}×</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {!rows.length && (
          <p className="p-4 text-sm text-muted-foreground" data-testid="ads-empty-rows">
            {ads.length === 0 ? "暂无广告数据" : "没有匹配的广告"}
          </p>
        )}
      </div>

      {/* 开启投放确认弹窗（产品内 Dialog，不用原生 confirm） */}
      <Dialog
        open={confirmEnable !== null}
        onOpenChange={(open) => !open && setConfirmEnable(null)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>确认开启广告投放</DialogTitle>
            <DialogDescription>
              开启后该广告将恢复投放并产生费用，请核对以下信息：
            </DialogDescription>
          </DialogHeader>
          {confirmEnable && (
            <div className="space-y-1.5 rounded-xl bg-muted/50 p-3 text-xs">
              <div className="flex justify-between gap-2">
                <span className="text-muted-foreground">广告</span>
                <span className="font-medium text-foreground">{confirmEnable.name}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-muted-foreground">所属广告组</span>
                <span className="font-medium text-foreground">{confirmEnable.adsetName}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-muted-foreground">账户</span>
                <span className="font-medium text-foreground">
                  {platformShortLabel(confirmEnable.platform)} · {confirmEnable.accountName}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-muted-foreground">当前预算</span>
                <span className="font-mono font-semibold text-foreground">
                  {formatConfirmBudget(confirmEnable)}
                </span>
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmEnable(null)}>
              取消
            </Button>
            <Button
              onClick={() => {
                const target = confirmEnable;
                setConfirmEnable(null);
                if (target) void executeSetStatus(target, true);
              }}
            >
              确认开启
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
