import type { EngineKind, RuntimeOptionChoice, SessionRuntimeState } from "@lumi-desktop/shared";
import { Check, ChevronDown, RefreshCw, Search } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import lumiLogoUrl from "../assets/lumi-logo.png";
import type { DaemonHealth } from "../lib/daemon.ts";

const RUNTIME_CATALOG_KEY = "lumi.runtime.catalog.v1";

function loadPersistedCatalog(): Partial<Record<EngineKind, SessionRuntimeState>> {
  try {
    const raw = window.localStorage.getItem(RUNTIME_CATALOG_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Partial<Record<EngineKind, SessionRuntimeState>>;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function savePersistedCatalog(data: Partial<Record<EngineKind, SessionRuntimeState>>): void {
  try {
    window.localStorage.setItem(RUNTIME_CATALOG_KEY, JSON.stringify(data));
  } catch {
    // 忽略配额限制
  }
}

interface RuntimeModelPopoverProps {
  activeEngine: EngineKind;
  activePiModelId: string;
  health: DaemonHealth | null;
  runtimeState: SessionRuntimeState | null;
  catalogs?: Partial<Record<EngineKind, SessionRuntimeState>>;
  loadingRuntimeState: boolean;
  onSelectEngine: (engine: EngineKind) => void;
  onSelectModel: (engine: EngineKind, modelValue: string) => void;
  onSelectEngineAndModel?: (engine: EngineKind, modelValue: string) => void;
  onSelectEffort: (effortValue: string) => void;
  onRefresh: () => void;
  fetchModelsForEngine: (
    engine: EngineKind,
    refresh?: boolean,
  ) => Promise<SessionRuntimeState | null>;
}

const PI_DEFAULT_MODELS: RuntimeOptionChoice[] = [
  { value: "deepseek/deepseek-v4.1-flash-1214", name: "DeepSeek 4.1 Flash" },
  { value: "deepseek/deepseek-v3.2", name: "DeepSeek V3.2" },
  { value: "qwen/qwen3-235b-a22b", name: "Qwen 3" },
];

const AGENT_META: Array<{ kind: EngineKind; label: string }> = [
  { kind: "pi", label: "Lumi 运行时" },
  { kind: "acp-claude", label: "Claude Code" },
  { kind: "acp-codex", label: "Codex" },
  { kind: "acp-antigravity", label: "Antigravity" },
  { kind: "acp-gemini", label: "Gemini CLI" },
];

export function AgentBrandIcon({
  kind,
  className = "h-4 w-4",
}: {
  kind: EngineKind;
  className?: string;
}) {
  if (kind === "pi") {
    return (
      <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded bg-white p-[1px]">
        <img src={lumiLogoUrl} alt="Lumi" className="h-full w-full object-contain" />
      </span>
    );
  }
  if (kind === "acp-claude") {
    return (
      <svg
        viewBox="0 0 24 24"
        className={`${className} shrink-0 text-[#D97757]`}
        fill="none"
        aria-hidden="true"
      >
        <path
          d="M12 2v20M2 12h20M4.93 4.93l14.14 14.14M19.07 4.93L4.93 19.07M8.17 2.76l7.66 18.48M21.24 8.17L2.76 15.83"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
        />
      </svg>
    );
  }
  if (kind === "acp-codex") {
    return (
      <svg
        viewBox="0 0 24 24"
        className={`${className} shrink-0 text-ink`}
        fill="none"
        aria-hidden="true"
      >
        <circle cx="12" cy="12" r="8.5" stroke="currentColor" strokeWidth="1.8" />
        <path
          d="M8.5 12c0-2.2 1.6-4 3.5-4s3.5 1.8 3.5 4-1.6 4-3.5 4-3.5-1.8-3.5-4Z"
          stroke="currentColor"
          strokeWidth="1.6"
        />
        <path
          d="M12 3.5v4.5M12 16v4.5M3.5 12H8M16 12h4.5"
          stroke="currentColor"
          strokeWidth="1.6"
        />
      </svg>
    );
  }
  if (kind === "acp-antigravity") {
    return (
      <svg viewBox="0 0 24 24" className={`${className} shrink-0`} fill="none" aria-hidden="true">
        <defs>
          <linearGradient
            id="agy-grad"
            x1="3"
            y1="20"
            x2="21"
            y2="4"
            gradientUnits="userSpaceOnUse"
          >
            <stop offset="0%" stopColor="#4285F4" />
            <stop offset="45%" stopColor="#34A853" />
            <stop offset="75%" stopColor="#FBBC05" />
            <stop offset="100%" stopColor="#EA4335" />
          </linearGradient>
        </defs>
        <path
          d="M4.5 19.5C7.2 12 9.4 5 12 5s4.8 7 7.5 14.5c-2.6-2.4-5-3.6-7.5-3.6s-4.9 1.2-7.5 3.6Z"
          fill="url(#agy-grad)"
        />
      </svg>
    );
  }
  return (
    <svg
      viewBox="0 0 24 24"
      className={`${className} shrink-0 text-[#60a5fa]`}
      fill="currentColor"
      aria-hidden="true"
    >
      <path d="M12 2c.7 5.2 4.8 9.3 10 10-5.2.7-9.3 4.8-10 10-.7-5.2-4.8-9.3-10-10 5.2-.7 9.3-4.8 10-10Z" />
    </svg>
  );
}

function shortEffortLabel(value: string | null, options: RuntimeOptionChoice[]): string {
  if (!value) return "";
  if (value === "medium") return "Med";
  if (value === "xhigh") return "Extra";
  const matched = options.find((o) => o.value === value);
  if (matched) return matched.name === "Medium" ? "Med" : matched.name;
  return value.charAt(0).toUpperCase() + value.slice(1);
}

export function RuntimeModelPopover({
  activeEngine,
  activePiModelId,
  health,
  runtimeState,
  catalogs,
  loadingRuntimeState,
  onSelectEngine,
  onSelectModel,
  onSelectEngineAndModel,
  onSelectEffort,
  onRefresh,
  fetchModelsForEngine,
}: RuntimeModelPopoverProps) {
  const [open, setOpen] = useState(false);
  const [browsingEngine, setBrowsingEngine] = useState<EngineKind>(activeEngine);
  const [query, setQuery] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [cachedStates, setCachedStates] = useState<
    Partial<Record<EngineKind, SessionRuntimeState>>
  >(() => loadPersistedCatalog());
  const [loadingTab, setLoadingTab] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setBrowsingEngine(activeEngine);
  }, [activeEngine]);

  useEffect(() => {
    if (!catalogs) return;
    const entries = Object.entries(catalogs).filter((e): e is [EngineKind, SessionRuntimeState] =>
      Boolean(e[1]?.models?.length),
    );
    if (entries.length === 0) return;
    setCachedStates((prev) => {
      const next = { ...prev };
      for (const [k, v] of entries) {
        next[k] = v;
      }
      savePersistedCatalog(next);
      return next;
    });
  }, [catalogs]);

  useEffect(() => {
    if (runtimeState && runtimeState.models.length > 0) {
      setCachedStates((prev) => {
        const next = { ...prev, [runtimeState.engineKind]: runtimeState };
        savePersistedCatalog(next);
        return next;
      });
    }
  }, [runtimeState]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const cliAvailMap = useMemo(() => {
    const map = new Map<EngineKind, boolean>();
    map.set("pi", true);
    for (const cli of health?.cliEngines ?? []) {
      map.set(cli.kind, cli.available);
    }
    return map;
  }, [health]);

  const handleBrowseEngine = async (kind: EngineKind) => {
    setBrowsingEngine(kind);
    if (kind === "pi") return;
    if (!cliAvailMap.get(kind)) return;
    if (cachedStates[kind]?.models.length) return;
    setLoadingTab(true);
    try {
      const st = await fetchModelsForEngine(kind, false);
      if (st && st.models.length > 0) {
        setCachedStates((prev) => {
          const next = { ...prev, [kind]: st };
          savePersistedCatalog(next);
          return next;
        });
      }
    } finally {
      setLoadingTab(false);
    }
  };

  const browsingState =
    browsingEngine === activeEngine
      ? (runtimeState ?? cachedStates[browsingEngine])
      : cachedStates[browsingEngine];

  const modelsForTab: RuntimeOptionChoice[] = useMemo(() => {
    if (browsingEngine === "pi") {
      return cachedStates.pi?.models.length ? cachedStates.pi.models : PI_DEFAULT_MODELS;
    }
    if (browsingState?.models.length) return browsingState.models;
    const meta = AGENT_META.find((a) => a.kind === browsingEngine);
    return cliAvailMap.get(browsingEngine)
      ? [{ value: "default", name: `${meta?.label ?? browsingEngine}（默认）` }]
      : [];
  }, [browsingEngine, browsingState, cachedStates.pi, cliAvailMap]);

  const visibleModels = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) {
      return modelsForTab.map((m) => ({ engine: browsingEngine, model: m }));
    }
    const items: Array<{ engine: EngineKind; model: RuntimeOptionChoice }> = [];
    for (const ag of AGENT_META) {
      if (!cliAvailMap.get(ag.kind)) continue;
      const list =
        ag.kind === "pi"
          ? cachedStates.pi?.models.length
            ? cachedStates.pi.models
            : PI_DEFAULT_MODELS
          : (cachedStates[ag.kind]?.models ?? [{ value: "default", name: ag.label }]);
      for (const m of list) {
        if (
          m.name.toLowerCase().includes(q) ||
          m.value.toLowerCase().includes(q) ||
          ag.label.toLowerCase().includes(q)
        ) {
          items.push({ engine: ag.kind, model: m });
        }
      }
    }
    return items;
  }, [query, modelsForTab, browsingEngine, cliAvailMap, cachedStates]);

  // 触发按钮显示文案（如 `Gemini Neon  Med ⌄`）
  const activeModelDisplay = useMemo(() => {
    if (activeEngine === "pi") {
      const found = PI_DEFAULT_MODELS.find((m) => m.value === activePiModelId);
      return found?.name ?? activePiModelId;
    }
    const cur = runtimeState?.currentModel;
    if (cur && runtimeState?.models.length) {
      const found = runtimeState.models.find((m) => m.value === cur);
      if (found) return found.name;
    }
    return AGENT_META.find((a) => a.kind === activeEngine)?.label ?? activeEngine;
  }, [activeEngine, activePiModelId, runtimeState]);

  const effortOptions = runtimeState?.efforts ?? [];
  const activeEffortValue = runtimeState?.currentEffort ?? effortOptions[0]?.value ?? null;
  const activeEffortIndex = Math.max(
    0,
    effortOptions.findIndex((o) => o.value === activeEffortValue),
  );
  const effortShort = shortEffortLabel(activeEffortValue, effortOptions);

  const handleRefreshClick = async () => {
    setRefreshing(true);
    try {
      onRefresh();
      if (browsingEngine !== "pi" && cliAvailMap.get(browsingEngine)) {
        const st = await fetchModelsForEngine(browsingEngine, true);
        if (st && st.models.length > 0) {
          setCachedStates((prev) => {
            const next = { ...prev, [browsingEngine]: st };
            savePersistedCatalog(next);
            return next;
          });
        }
      }
    } finally {
      setTimeout(() => setRefreshing(false), 300);
    }
  };

  return (
    <div ref={containerRef} className="relative">
      {/* Orca 同款单胶囊触发钮：`[Icon] Gemini Neon  Med ⌄` */}
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[12px] transition ${
          open ? "bg-secondary text-ink" : "text-ink hover:bg-secondary/75"
        }`}
      >
        <AgentBrandIcon kind={activeEngine} className="h-4 w-4" />
        <span className="max-w-[150px] truncate font-medium">
          {loadingRuntimeState && activeEngine !== "pi" && !runtimeState
            ? "加载中…"
            : activeModelDisplay}
        </span>
        {effortShort && <span className="text-ink-muted">{effortShort}</span>}
        <ChevronDown className="h-3.5 w-3.5 text-ink-muted" />
      </button>

      {/* Orca 同款向上弹出双栏面板：搜索栏 + 左侧智能体图标轨 + 右侧模型列表 + 底部 Effort 滑块 */}
      {open && (
        <div className="absolute right-0 bottom-full z-50 mb-2 w-[348px] overflow-hidden rounded-2xl border border-border bg-popover shadow-2xl">
          {/* 顶部搜索 + 刷新 */}
          <div className="flex items-center gap-2 border-b border-border px-3 py-2.5">
            <Search className="h-3.5 w-3.5 shrink-0 text-ink-faint" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索所有模型和智能体..."
              className="w-full bg-transparent text-xs text-ink placeholder:text-ink-faint outline-none"
            />
            <button
              type="button"
              onClick={() => void handleRefreshClick()}
              title="刷新模型列表"
              className="rounded-md p-1 text-ink-muted transition hover:bg-accent hover:text-ink"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />
            </button>
          </div>

          {/* 中部双栏 */}
          <div className="flex min-h-[220px] max-h-[280px]">
            {/* 左侧智能体图标竖栏 */}
            <div className="flex w-12 shrink-0 flex-col items-center gap-1.5 border-r border-border py-2.5">
              {AGENT_META.map((ag) => {
                const avail = Boolean(cliAvailMap.get(ag.kind));
                const selected = browsingEngine === ag.kind;
                return (
                  <button
                    key={ag.kind}
                    type="button"
                    disabled={!avail}
                    title={avail ? ag.label : `${ag.label}（未安装）`}
                    onClick={() => void handleBrowseEngine(ag.kind)}
                    className={`flex h-9 w-9 items-center justify-center rounded-xl transition disabled:cursor-not-allowed disabled:opacity-30 ${
                      selected ? "bg-accent ring-1 ring-border shadow-xs" : "hover:bg-accent/55"
                    }`}
                  >
                    <AgentBrandIcon kind={ag.kind} className="h-4 w-4" />
                  </button>
                );
              })}
            </div>

            {/* 右侧模型列表 */}
            <div className="flex-1 overflow-y-auto p-1.5">
              {loadingTab ? (
                <div className="flex h-full items-center justify-center text-xs text-ink-faint">
                  加载模型中…
                </div>
              ) : visibleModels.length === 0 ? (
                <div className="flex h-full items-center justify-center text-xs text-ink-faint">
                  无匹配模型
                </div>
              ) : (
                <div className="space-y-0.5">
                  {visibleModels.map(({ engine, model }) => {
                    const isCurrent =
                      engine === activeEngine &&
                      (engine === "pi"
                        ? model.value === activePiModelId
                        : model.value === "default" || model.value === runtimeState?.currentModel);
                    return (
                      <button
                        key={`${engine}:${model.value}`}
                        type="button"
                        onClick={() => {
                          if (onSelectEngineAndModel) {
                            onSelectEngineAndModel(engine, model.value);
                          } else {
                            if (engine !== activeEngine) {
                              onSelectEngine(engine);
                            }
                            if (model.value !== "default" || browsingState?.models.length) {
                              onSelectModel(engine, model.value);
                            }
                          }
                          setQuery("");
                          setOpen(false);
                        }}
                        className={`flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-[13px] transition ${
                          isCurrent
                            ? "bg-accent font-medium text-ink"
                            : "text-ink hover:bg-accent/55"
                        }`}
                      >
                        <span className="truncate">{model.name}</span>
                        {isCurrent && <Check className="h-3.5 w-3.5 shrink-0 text-ink" />}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {/* 底部 Orca 同款 Effort 分段滑块（仅当前运行时提供 effort 档位时显示） */}
          {browsingEngine === activeEngine && effortOptions.length > 1 && (
            <div className="flex items-center gap-3 border-t border-border px-3.5 py-2.5">
              <span className="w-10 shrink-0 text-xs font-medium text-ink">
                {effortShort || "High"}
              </span>

              <div className="relative flex flex-1 items-center">
                {/* 轨道底槽 */}
                <div className="relative h-6 w-full overflow-hidden rounded-full bg-secondary">
                  {/* 已填充黑色/主色段 */}
                  <div
                    className="h-full rounded-full bg-ink/85 transition-all"
                    style={{
                      width: `${
                        effortOptions.length > 1
                          ? 12 + (activeEffortIndex / (effortOptions.length - 1)) * 76
                          : 100
                      }%`,
                    }}
                  />
                  {/* 档位刻度点 */}
                  <div className="pointer-events-none absolute inset-0 flex items-center justify-between px-3">
                    {effortOptions.map((opt, idx) => (
                      <span
                        key={opt.value}
                        className={`h-1 w-1 rounded-full ${
                          idx <= activeEffortIndex ? "bg-background/60" : "bg-ink-faint/55"
                        }`}
                      />
                    ))}
                  </div>
                </div>

                {/* 可拖动 / 可点击的透明原生 range 覆盖层 + 白色圆形滑块 */}
                <div
                  className="pointer-events-none absolute top-1/2 h-5 w-5 -translate-x-1/2 -translate-y-1/2 rounded-full border border-border bg-white shadow-md transition-all"
                  style={{
                    left: `${
                      effortOptions.length > 1
                        ? 8 + (activeEffortIndex / (effortOptions.length - 1)) * 84
                        : 50
                    }%`,
                  }}
                />
                <input
                  type="range"
                  min={0}
                  max={effortOptions.length - 1}
                  step={1}
                  value={activeEffortIndex}
                  onChange={(e) => {
                    const nextOpt = effortOptions[Number(e.target.value)];
                    if (nextOpt) onSelectEffort(nextOpt.value);
                  }}
                  aria-label="思考深度"
                  className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                />
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
