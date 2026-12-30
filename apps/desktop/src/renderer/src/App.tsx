import type {
  ByokProviderId,
  EngineKind,
  ExecutionTarget,
  LocalMediaItem,
  LumiRunEvent,
  SessionDto,
  SessionRuntimeState,
  WorkspaceDto,
} from "@lumi-desktop/shared";
import {
  ArrowUp,
  AtSign,
  CornerUpLeft,
  FilePlus2,
  FileText,
  Film,
  Folder,
  FolderOpen,
  FolderPlus,
  Loader2,
  PanelLeft,
  PanelRight,
  Paperclip,
  Play,
  RotateCcw,
  Slash,
  Square,
  X,
} from "lucide-react";
import {
  type ClipboardEvent,
  type DragEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { clearSlashSkillsCache } from "@/components/chat/slash-skill-picker";
import { PlatformIcon } from "@/components/platform-icon";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  type Workspace as CloudWorkspace,
  type Me,
  skillsApi,
  type TenantQuota,
  tenantApi,
  workspacesApi,
} from "@/lib/api";
import { useUiStore } from "@/store/ui";
import { AccountsView as WebAccountsView } from "@/views/accounts-view";
import { AnalyticsView as WebAnalyticsView } from "@/views/data-view";
import { OnboardingView as WebOnboardingView } from "@/views/onboarding-view";
import { OpsView as WebOpsView } from "@/views/ops-view";
import { type SettingsTab, SettingsView as WebSettingsView } from "@/views/settings-view";
import { TasksView as WebTasksView } from "@/views/tasks-view";
import type { UpdateStatus } from "../../preload/index.ts";
import {
  type AtMentionMatch,
  AtMentionPopover,
  detectAtMention,
  type MentionOption,
  removeAtMentionToken,
} from "./components/AtMentionPopover.tsx";
import { DesktopChatThread, type LiveToolTrace } from "./components/chat/DesktopChatThread.tsx";
import { InspectorPane } from "./components/InspectorPane.tsx";
import { LumiLogo } from "./components/LumiLogo.tsx";
import { SettingsModal } from "./components/Modals.tsx";
import { OnboardingWizard } from "./components/OnboardingWizard.tsx";
import { RuntimeModelPopover } from "./components/RuntimeModelPopover.tsx";
import { UnifiedAssetsView } from "./components/UnifiedAssetsView.tsx";
import { type MainViewKind, WorkspaceSidebar } from "./components/WorkspaceSidebar.tsx";
import {
  type ApprovalItem,
  type DaemonHealth,
  type DefaultRuntimeConfig,
  daemonApi,
  getDaemonBaseUrlSnapshot,
  type HostStatusInfo,
  type LocalAttachmentItem,
  type LumiCloudAccount,
  type MessageItem,
  type ProviderItem,
  resolveDaemonBaseUrl,
  type SkillItem,
  subscribeDaemonBaseUrl,
} from "./lib/daemon.ts";

const ONBOARDING_DONE_KEY = "lumi.onboarding.completed.v2";
const EXEC_TARGET_KEY = "lumi.execution.target.v1";
const EXEC_DISTRO_KEY = "lumi.execution.distro.v1";
const CLOUD_WS_KEY = "lumi.cloud.workspace.v1";
const INSPECTOR_OPEN_KEY = "lumi.inspector.open.v1";
const LAST_RUNTIME_KEY = "lumi.last.runtime.v1";
const MAX_QUEUED_PROMPTS = 3;

interface SessionLiveRun {
  runId: string;
  startedAtMs: number;
  engine: EngineKind;
  streamingText: string;
  streamingThinking: string;
  toolTraces: LiveToolTrace[];
}

const EMPTY_TOOL_TRACES: LiveToolTrace[] = [];
const EMPTY_QUEUED_PROMPTS: Array<{ id: string; text: string }> = [];

interface SavedRuntimePreference {
  engineKind?: EngineKind;
  models?: Partial<Record<EngineKind, { model?: string; effort?: string }>>;
}

function readSavedRuntimePreference(): SavedRuntimePreference {
  try {
    const raw = window.localStorage.getItem(LAST_RUNTIME_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as SavedRuntimePreference;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function writeSavedRuntimePreference(patch: {
  engineKind?: EngineKind;
  modelForEngine?: { engineKind: EngineKind; model?: string; effort?: string };
}): void {
  try {
    const prev = readSavedRuntimePreference();
    const nextModels = { ...(prev.models ?? {}) };
    if (patch.modelForEngine) {
      const { engineKind, model, effort } = patch.modelForEngine;
      nextModels[engineKind] = {
        ...(nextModels[engineKind] ?? {}),
        ...(model !== undefined ? { model } : {}),
        ...(effort !== undefined ? { effort } : {}),
      };
    }
    const next: SavedRuntimePreference = {
      engineKind: patch.engineKind ?? prev.engineKind,
      models: nextModels,
    };
    window.localStorage.setItem(LAST_RUNTIME_KEY, JSON.stringify(next));
  } catch {
    // 忽略存储异常
  }
}

const EMPTY_SESSIONS: SessionDto[] = [];

const STARTER_CARDS = [
  {
    title: "改写多平台社媒文案",
    desc: "把核心卖点拆成 TikTok、Instagram、X 合规发布稿",
    prompt:
      "/platform_adapter 结合品牌知识库，把这份卖点改写成 TikTok、Instagram 和 X 的发布文案：",
  },
  {
    title: "本地视频拆解与剪辑",
    desc: "直接扫描本地文件夹原片并输出成片，不上传原片",
    prompt: "/reels_scripting 扫描本机素材目录里的视频，结合品牌知识库给出剪辑与口播方案",
  },
  {
    title: "合规体检 + 本机签核",
    desc: "检查画幅、违禁词并生成发布签核卡，签字再发",
    prompt: "/publishing 核对本地成片规格与违禁词，检查通过后生成待签核发布卡",
  },
  {
    title: "评论与数据复盘",
    desc: "结合账号表现给出下周高转化选题方向",
    prompt: "结合品牌知识库和近期账号表现，输出下周 5 条高转化短视频选题",
  },
];

function formatCompactTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

function ContextRing({
  percent,
  usedTokens,
  windowTokens,
}: {
  percent: number;
  usedTokens: number;
  windowTokens: number;
}) {
  const clamped = Math.max(0, Math.min(100, percent));
  const r = 6.5;
  const c = 2 * Math.PI * r;
  const dashOffset = c * (1 - clamped / 100);
  const strokeColor =
    clamped >= 90 ? "var(--danger)" : clamped >= 75 ? "var(--beacon)" : "currentColor";
  const label =
    windowTokens > 0
      ? `上下文 ${clamped}%（${formatCompactTokens(usedTokens)} / ${formatCompactTokens(windowTokens)}）`
      : `上下文 ${clamped}%`;

  return (
    <span
      title={label}
      className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[11px] text-ink-muted"
    >
      <svg viewBox="0 0 18 18" className="h-4 w-4 -rotate-90" aria-hidden="true">
        <circle
          cx="9"
          cy="9"
          r={r}
          fill="none"
          stroke="currentColor"
          strokeOpacity="0.2"
          strokeWidth="2.2"
        />
        <circle
          cx="9"
          cy="9"
          r={r}
          fill="none"
          stroke={strokeColor}
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={dashOffset}
        />
      </svg>
      {windowTokens > 0 && <span className="font-mono text-[10.5px]">{clamped}%</span>}
    </span>
  );
}

export function App() {
  const theme = useUiStore((s) => s.theme);
  const setTheme = useUiStore((s) => s.setTheme);
  const setResolvedDark = useUiStore((s) => s.setResolvedDark);
  const [activeView, setActiveView] = useState<MainViewKind>("chat");
  const activeViewRef = useRef<MainViewKind>(activeView);
  activeViewRef.current = activeView;
  const [leftOpen, setLeftOpen] = useState(true);
  const [rightOpen, setRightOpen] = useState<boolean>(
    () => window.localStorage.getItem(INSPECTOR_OPEN_KEY) !== "0",
  );

  useEffect(() => {
    window.localStorage.setItem(INSPECTOR_OPEN_KEY, rightOpen ? "1" : "0");
  }, [rightOpen]);

  const [showOnboarding, setShowOnboarding] = useState(
    () => window.localStorage.getItem(ONBOARDING_DONE_KEY) !== "1",
  );
  const [onboardingStep, setOnboardingStep] = useState<1 | 2 | 3>(1);
  const daemonBase = useSyncExternalStore(subscribeDaemonBaseUrl, getDaemonBaseUrlSnapshot);
  const [inlinePreviewItem, setInlinePreviewItem] = useState<LocalMediaItem | null>(null);
  const [updateStatus, setUpdateStatus] = useState<UpdateStatus | null>(null);

  const [health, setHealth] = useState<DaemonHealth | null>(null);
  const [hostStatus, setHostStatus] = useState<HostStatusInfo | null>(null);
  const [switchingHost, setSwitchingHost] = useState(false);
  const [lumiAccount, setLumiAccount] = useState<LumiCloudAccount | null>(null);
  const [extraCloudWorkspaces, setExtraCloudWorkspaces] = useState<CloudWorkspace[]>([]);
  const [selectedCloudWsId, setSelectedCloudWsId] = useState<string | null>(
    () => window.localStorage.getItem(CLOUD_WS_KEY) || null,
  );
  const [onboardingTargetWsId, setOnboardingTargetWsId] = useState<string | null>(null);
  const [settingsInitialTab, setSettingsInitialTab] = useState<SettingsTab>("general");
  const [cloudQuota, setCloudQuota] = useState<TenantQuota | null>(null);
  const [cloudQuotaLoading, setCloudQuotaLoading] = useState(false);
  const [cloudQuotaError, setCloudQuotaError] = useState<string | null>(null);
  const [webToast, setWebToast] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const [daemonError, setDaemonError] = useState<string | null>(null);

  const showToast = useCallback((msg: string) => {
    setWebToast(msg);
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setWebToast(null), 3500);
  }, []);
  const [providers, setProviders] = useState<ProviderItem[]>([]);
  const [skills, setSkills] = useState<SkillItem[]>([]);
  const [cloudCustomSkills, setCloudCustomSkills] = useState<SkillItem[]>([]);
  const [hasLumipathToken, setHasLumipathToken] = useState(false);

  const [workspaces, setWorkspaces] = useState<WorkspaceDto[]>([]);
  const workspacesRef = useRef<WorkspaceDto[]>(workspaces);
  workspacesRef.current = workspaces;
  const [sessionsByWs, setSessionsByWs] = useState<Record<string, SessionDto[]>>({});
  const [selectedWsId, setSelectedWsId] = useState<string | null>(null);
  const selectedWsIdRef = useRef<string | null>(selectedWsId);
  selectedWsIdRef.current = selectedWsId;
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);
  const selectedSessionIdRef = useRef<string | null>(selectedSessionId);
  selectedSessionIdRef.current = selectedSessionId;
  const [sessionUnreadStatus, setSessionUnreadStatus] = useState<
    Record<string, "completed" | "failed">
  >({});
  const lastUserPromptRef = useRef<Record<string, string>>({});

  const [messages, setMessages] = useState<MessageItem[]>([]);
  const [mediaItems, setMediaItems] = useState<LocalMediaItem[]>([]);
  const [localApprovals, setLocalApprovals] = useState<ApprovalItem[]>([]);

  const [activeEngine, setActiveEngine] = useState<EngineKind>(
    () => readSavedRuntimePreference().engineKind ?? "pi",
  );
  const [defaultRuntime, setDefaultRuntime] = useState<DefaultRuntimeConfig>({
    engineKind: "pi",
    modelId: null,
  });
  const defaultRuntimeRef = useRef(defaultRuntime);
  defaultRuntimeRef.current = defaultRuntime;
  const [executionTarget, setExecutionTarget] = useState<ExecutionTarget>(() =>
    window.localStorage.getItem(EXEC_TARGET_KEY) === "wsl" ? "wsl" : "local",
  );
  const [wslDistro, setWslDistro] = useState<string | null>(
    () => window.localStorage.getItem(EXEC_DISTRO_KEY) || null,
  );
  const [activeProvider, setActiveProvider] = useState<ByokProviderId>("openrouter");
  const [activeModelId, setActiveModelId] = useState("deepseek/deepseek-v4.1-flash-1214");
  const [runtimeState, setRuntimeState] = useState<SessionRuntimeState | null>(null);
  const [runtimeCatalogs, setRuntimeCatalogs] = useState<
    Partial<Record<EngineKind, SessionRuntimeState>>
  >({});
  const runtimeCatalogsRef = useRef(runtimeCatalogs);
  runtimeCatalogsRef.current = runtimeCatalogs;
  const [loadingRuntimeState, setLoadingRuntimeState] = useState(false);
  const skipNextRuntimeFetchRef = useRef(false);

  const [inputText, setInputText] = useState("");
  const [showSkillPalette, setShowSkillPalette] = useState(false);
  const [skillActiveIdx, setSkillActiveIdx] = useState(0);
  const [mentionOpen, setMentionOpen] = useState(false);
  const [mentionMatch, setMentionMatch] = useState<AtMentionMatch | null>(null);
  const [mentionActiveIdx, setMentionActiveIdx] = useState(0);
  const [attachedMentions, setAttachedMentions] = useState<MentionOption[]>([]);
  const [attachingFiles, setAttachingFiles] = useState(false);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const [attachMenuOpen, setAttachMenuOpen] = useState(false);
  const dragDepthRef = useRef(0);
  const filePickerFallbackRef = useRef<HTMLInputElement | null>(null);
  const mentionItemsRef = useRef<MentionOption[]>([]);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const [liveRunsBySession, setLiveRunsBySession] = useState<Record<string, SessionLiveRun>>({});
  const [queuedPromptsBySession, setQueuedPromptsBySession] = useState<
    Record<string, Array<{ id: string; text: string }>>
  >({});
  const queuedPromptsBySessionRef = useRef<Record<string, Array<{ id: string; text: string }>>>({});
  const [actionNoticeBySession, setActionNoticeBySession] = useState<Record<string, string>>({});

  const [showSettingsModal, setShowSettingsModal] = useState(false);
  const [settingsProvider, setSettingsProvider] = useState<ByokProviderId>("openrouter");
  const [settingsApiKey, setSettingsApiKey] = useState("");
  const [settingsBaseUrl, setSettingsBaseUrl] = useState("");
  const [settingsModel, setSettingsModel] = useState("");
  const [lumipathTokenDraft, setLumipathTokenDraft] = useState("");

  const unsubBySessionRef = useRef<Record<string, () => void>>({});
  const pendingCancelBySessionRef = useRef<Record<string, boolean>>({});

  const currentLiveRun = selectedSessionId ? (liveRunsBySession[selectedSessionId] ?? null) : null;
  const activeRunId = currentLiveRun?.runId ?? null;
  const activeRunStartedAtMs = currentLiveRun?.startedAtMs;
  const activeRunEngine = currentLiveRun?.engine ?? null;
  const streamingText = currentLiveRun?.streamingText ?? "";
  const streamingThinking = currentLiveRun?.streamingThinking ?? "";
  const toolTraces = currentLiveRun?.toolTraces ?? EMPTY_TOOL_TRACES;
  const queuedPrompts = selectedSessionId
    ? (queuedPromptsBySession[selectedSessionId] ?? EMPTY_QUEUED_PROMPTS)
    : EMPTY_QUEUED_PROMPTS;
  const actionNotice = selectedSessionId
    ? (actionNoticeBySession[selectedSessionId] ?? null)
    : null;
  const hasAnyActiveRun = Object.keys(liveRunsBySession).length > 0;
  const runningSessionIds = useMemo(
    () => new Set(Object.keys(liveRunsBySession)),
    [liveRunsBySession],
  );

  const setSessionActionNotice = useCallback((sessionId: string | null, notice: string | null) => {
    if (!sessionId) return;
    setActionNoticeBySession((prev) => {
      if (!notice) {
        if (!(sessionId in prev)) return prev;
        const next = { ...prev };
        delete next[sessionId];
        return next;
      }
      return { ...prev, [sessionId]: notice };
    });
  }, []);

  const updateSessionQueuedPrompts = useCallback(
    (
      sessionId: string,
      updater: (prev: Array<{ id: string; text: string }>) => Array<{ id: string; text: string }>,
    ) => {
      const current = queuedPromptsBySessionRef.current[sessionId] ?? [];
      const nextList = updater(current);
      if (nextList.length === 0) {
        const nextMap = { ...queuedPromptsBySessionRef.current };
        delete nextMap[sessionId];
        queuedPromptsBySessionRef.current = nextMap;
      } else {
        queuedPromptsBySessionRef.current = {
          ...queuedPromptsBySessionRef.current,
          [sessionId]: nextList,
        };
      }
      setQueuedPromptsBySession(queuedPromptsBySessionRef.current);
    },
    [],
  );

  const clearSessionLiveRun = useCallback((sessionId: string, matchRunId?: string) => {
    setLiveRunsBySession((prev) => {
      const existing = prev[sessionId];
      if (!existing) return prev;
      if (matchRunId && existing.runId !== matchRunId) return prev;
      const next = { ...prev };
      delete next[sessionId];
      return next;
    });
  }, []);

  const clearAllLiveRuns = useCallback(() => {
    for (const unsub of Object.values(unsubBySessionRef.current)) {
      unsub();
    }
    unsubBySessionRef.current = {};
    pendingCancelBySessionRef.current = {};
    queuedPromptsBySessionRef.current = {};
    setLiveRunsBySession({});
    setQueuedPromptsBySession({});
    setActionNoticeBySession({});
  }, []);

  useEffect(() => {
    return () => {
      for (const unsub of Object.values(unsubBySessionRef.current)) {
        unsub();
      }
      unsubBySessionRef.current = {};
    };
  }, []);

  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      const isDark = theme === "dark" || (theme === "system" && mq.matches);
      document.documentElement.classList.toggle("dark", isDark);
      setResolvedDark(isDark);
    };
    apply();
    void window.lumiDesktop?.setTheme(theme);
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, [theme, setResolvedDark]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey) {
        const key = e.key.toLowerCase();
        if (key === "b") {
          e.preventDefault();
          setLeftOpen((v) => !v);
        } else if (key === "l") {
          e.preventDefault();
          setRightOpen((v) => !v);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const resetChatEphemeralState = useCallback(() => {
    setInputText("");
    setAttachedMentions([]);
    setMentionOpen(false);
    setMentionMatch(null);
    setShowSkillPalette(false);
    setSkillActiveIdx(0);
  }, []);

  useEffect(() => {
    void resolveDaemonBaseUrl();
  }, []);

  useEffect(() => {
    const bridge = window.lumiDesktop;
    if (!bridge) return;
    void bridge
      .getUpdateStatus()
      .then(setUpdateStatus)
      .catch(() => {});
    return bridge.onUpdateStatus((next) => {
      setUpdateStatus(next);
    });
  }, []);

  const handleCheckForUpdates = async () => {
    const bridge = window.lumiDesktop;
    if (!bridge) return;
    const st = await bridge.checkForUpdates();
    setUpdateStatus(st);
    if (st.stage === "up-to-date") {
      showToast(`已是最新版本 v${st.currentVersion}`);
    } else if (st.stage === "available" && st.manualDownloadOnly && st.latestVersion) {
      showToast(`发现新版本 v${st.latestVersion}，请前往下载`);
    } else if (st.stage === "unsupported") {
      showToast("开发模式下不执行自动更新");
    } else if (st.stage === "error" && st.error) {
      showToast(st.error);
    }
  };

  const handleInstallUpdate = async () => {
    const bridge = window.lumiDesktop;
    if (!bridge) return;
    if (hasAnyActiveRun) {
      showToast("请等待运行中的任务完成或停止后再重启更新");
      return;
    }
    const res = await bridge.quitAndInstallUpdate();
    if (!res.ok && res.error) {
      showToast(res.error);
    }
  };

  const selectedWorkspace = useMemo(
    () => workspaces.find((w) => w.id === selectedWsId) ?? null,
    [workspaces, selectedWsId],
  );

  const cloudWorkspaces = useMemo<CloudWorkspace[]>(() => {
    const base = lumiAccount?.workspaces ?? [];
    const seen = new Set(base.map((w) => w.id));
    const merged = [...base];
    for (const w of extraCloudWorkspaces) {
      if (!seen.has(w.id)) {
        seen.add(w.id);
        merged.push(w);
      }
    }
    return merged;
  }, [lumiAccount, extraCloudWorkspaces]);

  useEffect(() => {
    if (cloudWorkspaces.length === 0) return;
    if (!selectedCloudWsId || !cloudWorkspaces.some((w) => w.id === selectedCloudWsId)) {
      const firstId = cloudWorkspaces[0]?.id ?? null;
      setSelectedCloudWsId(firstId);
      if (firstId) window.localStorage.setItem(CLOUD_WS_KEY, firstId);
    }
  }, [cloudWorkspaces, selectedCloudWsId]);

  const handleSelectCloudWs = useCallback(
    (id: string) => {
      if (id !== selectedCloudWsId) {
        resetChatEphemeralState();
      }
      setSelectedCloudWsId(id);
      window.localStorage.setItem(CLOUD_WS_KEY, id);
    },
    [selectedCloudWsId, resetChatEphemeralState],
  );

  const handleCloudWsCreated = useCallback((ws: CloudWorkspace) => {
    setExtraCloudWorkspaces((prev) => (prev.some((x) => x.id === ws.id) ? prev : [...prev, ws]));
    setSelectedCloudWsId(ws.id);
    window.localStorage.setItem(CLOUD_WS_KEY, ws.id);
  }, []);

  const handleCloudWsRenamed = useCallback((wsId: string, name: string) => {
    setExtraCloudWorkspaces((prev) => prev.map((x) => (x.id === wsId ? { ...x, name } : x)));
    setLumiAccount((prev) =>
      prev
        ? {
            ...prev,
            workspaces: prev.workspaces.map((x) => (x.id === wsId ? { ...x, name } : x)),
          }
        : prev,
    );
  }, []);

  const activeCloudWorkspace = useMemo(
    () => cloudWorkspaces.find((w) => w.id === selectedCloudWsId) ?? null,
    [cloudWorkspaces, selectedCloudWsId],
  );

  const cloudRole: Me["role"] = (lumiAccount?.user?.role as Me["role"] | undefined) ?? "owner";
  const cloudMe: Me = useMemo(
    () => ({
      tenantId: lumiAccount?.user?.tenantId ?? "",
      userId: lumiAccount?.user?.userId ?? "",
      role: cloudRole,
      email: lumiAccount?.user?.email,
    }),
    [lumiAccount, cloudRole],
  );

  const loadCloudQuota = useCallback(
    async (refresh = false) => {
      if (!lumiAccount?.signedIn) return;
      setCloudQuotaLoading(true);
      setCloudQuotaError(null);
      try {
        const q = await tenantApi.getQuota(null, { refresh });
        setCloudQuota(q);
      } catch (err) {
        setCloudQuotaError(err instanceof Error ? err.message : "读取额度失败");
      } finally {
        setCloudQuotaLoading(false);
      }
    },
    [lumiAccount?.signedIn],
  );

  useEffect(() => {
    if (lumiAccount?.signedIn) {
      void loadCloudQuota(false);
      void skillsApi
        .list(null)
        .then((res) => {
          const custom = (res.custom ?? [])
            .filter((s) => s.enabled)
            .map((s) => ({ name: s.slug, description: s.description || s.title }));
          setCloudCustomSkills(custom);
        })
        .catch(() => setCloudCustomSkills([]));
    } else {
      setCloudCustomSkills([]);
    }
  }, [lumiAccount?.signedIn, loadCloudQuota]);

  const isNonChatPage = activeView !== "chat";
  const needsCloudSignIn =
    activeView === "ops" ||
    activeView === "data" ||
    activeView === "accounts" ||
    activeView === "onboarding" ||
    activeView === "settings";

  const refreshLocalApprovals = useCallback(async (wsId: string) => {
    try {
      const res = await daemonApi.listApprovals(wsId);
      setLocalApprovals(res.approvals);
    } catch {
      setLocalApprovals([]);
    }
  }, []);

  // 单一空间真相源：切到任意云端品牌空间时，自动绑定对应本机素材目录并切换该空间的对话与本机待签核卡
  useEffect(() => {
    if (!lumiAccount?.signedIn || !activeCloudWorkspace) return;
    let cancelled = false;
    void daemonApi
      .ensureCloudWorkspace({
        cloudWorkspaceId: activeCloudWorkspace.id,
        name: activeCloudWorkspace.name,
      })
      .then(({ workspace, sessions }) => {
        if (cancelled) return;
        setWorkspaces((prev) =>
          prev.some((w) => w.id === workspace.id)
            ? prev.map((w) => (w.id === workspace.id ? workspace : w))
            : [workspace, ...prev],
        );
        setSessionsByWs((prev) => ({ ...prev, [workspace.id]: sessions }));
        setSelectedWsId(workspace.id);
        const firstSes = sessions[0] ?? null;
        setSelectedSessionId((prev) => {
          const kept = prev ? sessions.find((s) => s.id === prev) : null;
          const targetSes = kept ?? firstSes;
          const nextEngine =
            targetSes?.engineKind ??
            workspace.defaultEngine ??
            defaultRuntimeRef.current.engineKind;
          if (nextEngine) setActiveEngine(nextEngine);
          return targetSes?.id ?? null;
        });
      })
      .catch(() => {});
    void refreshLocalApprovals(activeCloudWorkspace.id);
    return () => {
      cancelled = true;
    };
  }, [lumiAccount?.signedIn, activeCloudWorkspace, refreshLocalApprovals]);

  const handleChangeLocalDir = useCallback(async () => {
    const wsId = selectedWsIdRef.current;
    if (!wsId) return;
    const picked = await window.lumiDesktop?.pickDirectory();
    if (!picked) return;
    try {
      const { workspace } = await daemonApi.updateWorkspace(wsId, { rootDir: picked });
      setWorkspaces((prev) => prev.map((w) => (w.id === workspace.id ? workspace : w)));
      const media = await daemonApi.listWorkspaceMedia(workspace.id, true);
      setMediaItems(media.items);
      showToast(`已绑定本地素材目录：${workspace.rootDir}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "更换素材目录失败");
    }
  }, [showToast]);

  const handleLocalApprovalUpdated = useCallback((updated: ApprovalItem) => {
    setLocalApprovals((prev) =>
      prev.some((a) => a.id === updated.id)
        ? prev.map((a) => (a.id === updated.id ? updated : a))
        : [updated, ...prev],
    );
  }, []);

  const currentSessionApprovals = useMemo(
    () =>
      localApprovals.filter(
        (a) =>
          (!selectedWsId || a.workspaceId === selectedWsId) &&
          (!selectedSessionId || a.sessionId === selectedSessionId),
      ),
    [localApprovals, selectedWsId, selectedSessionId],
  );

  // 发布签核卡只走本机签核；只有在人点击「签字发布」那一步才触发发布执行（不提前上传 OSS）
  const handleLocalApprovalAction = useCallback(
    async (card: ApprovalItem, action: "sign" | "reject" | "retry") => {
      try {
        const res =
          action === "sign"
            ? await daemonApi.signApproval(card.id, card.version)
            : action === "reject"
              ? await daemonApi.rejectApproval(card.id, card.version)
              : await daemonApi.retryApproval(card.id, card.version);
        setLocalApprovals((prev) => prev.map((a) => (a.id === card.id ? res.approval : a)));
        if (res.approval.errorMessage) {
          showToast(res.approval.errorMessage);
        } else {
          showToast(
            action === "sign"
              ? "已签字并提交发布"
              : action === "reject"
                ? "已拒绝签核卡"
                : "已重新提交发布",
          );
        }
      } catch (err) {
        showToast(err instanceof Error ? err.message : "操作失败");
      }
    },
    [showToast],
  );

  const allSessionsMap = useMemo(() => {
    const map = new Map<string, SessionDto>();
    for (const list of Object.values(sessionsByWs)) {
      for (const s of list) map.set(s.id, s);
    }
    return map;
  }, [sessionsByWs]);

  const allSkills = useMemo(() => {
    const seen = new Set<string>();
    const merged: SkillItem[] = [];
    for (const s of [...cloudCustomSkills, ...skills]) {
      if (!seen.has(s.name)) {
        seen.add(s.name);
        merged.push(s);
      }
    }
    return merged;
  }, [cloudCustomSkills, skills]);

  // `/` 斜杠技能过滤匹配（不匹配 `/usr/local/bin` 等多段路径）
  const slashQuery = useMemo(() => {
    if (!inputText.startsWith("/")) return null;
    const m = /^\/([a-zA-Z0-9_-]*)$/.exec(inputText);
    return m ? (m[1] ?? "").toLowerCase() : null;
  }, [inputText]);

  const filteredSkills = useMemo(() => {
    const q = slashQuery ?? "";
    if (!q) return allSkills.slice(0, 12);
    return allSkills
      .filter((s) => s.name.toLowerCase().includes(q) || s.description.toLowerCase().includes(q))
      .slice(0, 12);
  }, [allSkills, slashQuery]);

  const safeSkillIdx =
    filteredSkills.length > 0 ? Math.min(skillActiveIdx, filteredSkills.length - 1) : 0;

  const refreshBootstrap = useCallback(async () => {
    try {
      const hs = await daemonApi.getHostStatus().catch(() => null);
      if (hs) {
        setHostStatus(hs);
        setExecutionTarget(hs.activeTarget);
        if (hs.activeDistro) setWslDistro(hs.activeDistro);
      }
      const [h, p, wsRes, skl, acc, defRt] = await Promise.all([
        daemonApi.getHealth(),
        daemonApi.getProviders(),
        daemonApi.listWorkspaces(),
        daemonApi.listSkills(),
        daemonApi.getLumiAccount(),
        daemonApi
          .getDefaultRuntime()
          .catch(() => ({ engineKind: "pi" as EngineKind, modelId: null })),
      ]);
      setHealth(h);
      setDefaultRuntime(defRt);
      if (h.wsl?.defaultDistro && !wslDistro) {
        setWslDistro(h.wsl.defaultDistro);
      }
      setProviders(p.providers);
      setHasLumipathToken(p.hasLumipathToken);
      setWorkspaces(wsRes.workspaces);
      setSkills(skl.skills);
      setLumiAccount(acc);
      setDaemonError(null);

      // 异步拉取全局持久化模型目录（秒回；若有后台预热中的引擎，5s 后再静默同步一次）
      void daemonApi
        .getRuntimeCatalog()
        .then((catRes) => {
          setRuntimeCatalogs((prev) => ({ ...prev, ...catRes.catalogs }));
          if (catRes.warming.length > 0) {
            window.setTimeout(() => {
              void daemonApi
                .getRuntimeCatalog()
                .then((retryRes) =>
                  setRuntimeCatalogs((prev) => ({ ...prev, ...retryRes.catalogs })),
                )
                .catch(() => {});
            }, 5_000);
          }
        })
        .catch(() => {});

      const sesPairs = await Promise.all(
        wsRes.workspaces.map(async (w) => {
          const r = await daemonApi.listSessions(w.id);
          return [w.id, r.sessions] as const;
        }),
      );
      const nextMap: Record<string, SessionDto[]> = {};
      for (const [wsId, list] of sesPairs) {
        nextMap[wsId] = list;
      }
      setSessionsByWs(nextMap);

      const liveSelectedWsId = selectedWsIdRef.current;
      const validSelected =
        liveSelectedWsId && wsRes.workspaces.some((w) => w.id === liveSelectedWsId)
          ? liveSelectedWsId
          : null;
      if (!validSelected) {
        // 已登录云端时，优先选与当前云端空间匹配的本机绑定空间，避免误落到旧的「WSL 工作区」导致会话/素材/云端 MCP 错位
        const savedCloudWsId = window.localStorage.getItem(CLOUD_WS_KEY);
        const preferredCloudId =
          acc.signedIn && savedCloudWsId && acc.workspaces.some((w) => w.id === savedCloudWsId)
            ? savedCloudWsId
            : acc.signedIn
              ? (acc.workspaces[0]?.id ?? null)
              : null;
        const matchedCloudLocal = preferredCloudId
          ? (wsRes.workspaces.find((w) => w.id === preferredCloudId) ?? null)
          : null;
        if (matchedCloudLocal) {
          setSelectedWsId(matchedCloudLocal.id);
          const firstSes = nextMap[matchedCloudLocal.id]?.[0] ?? null;
          setSelectedSessionId(firstSes?.id ?? null);
          setActiveEngine(
            firstSes?.engineKind ?? matchedCloudLocal.defaultEngine ?? defRt.engineKind,
          );
          setActiveProvider(matchedCloudLocal.defaultModel.provider);
          setActiveModelId(
            defRt.engineKind === "pi" && defRt.modelId
              ? defRt.modelId
              : matchedCloudLocal.defaultModel.modelId,
          );
        } else if (!preferredCloudId) {
          const firstWs = wsRes.workspaces[0] ?? null;
          setSelectedWsId(firstWs?.id ?? null);
          const firstSes = firstWs ? (nextMap[firstWs.id]?.[0] ?? null) : null;
          setSelectedSessionId(firstSes?.id ?? null);
          if (firstWs) {
            setActiveEngine(firstSes?.engineKind ?? firstWs.defaultEngine ?? defRt.engineKind);
            setActiveProvider(firstWs.defaultModel.provider);
            setActiveModelId(
              defRt.engineKind === "pi" && defRt.modelId
                ? defRt.modelId
                : firstWs.defaultModel.modelId,
            );
          } else {
            setActiveEngine(defRt.engineKind);
          }
        } else {
          setActiveEngine(defRt.engineKind);
        }
      } else {
        const currentWs = wsRes.workspaces.find((w) => w.id === validSelected);
        const currentSes = (nextMap[validSelected] ?? []).find(
          (s) => s.id === selectedSessionIdRef.current,
        );
        const resolvedEngine =
          currentSes?.engineKind ?? currentWs?.defaultEngine ?? defRt.engineKind;
        if (resolvedEngine) setActiveEngine(resolvedEngine);
      }
    } catch (err) {
      setDaemonError(
        err instanceof Error ? `本机服务尚未启动：${err.message}` : "本机服务尚未启动",
      );
    }
  }, [wslDistro]);

  const connectPreferredHostAndBootstrap = useCallback(async () => {
    const savedTarget = window.localStorage.getItem(EXEC_TARGET_KEY);
    const savedDistro = window.localStorage.getItem(EXEC_DISTRO_KEY);
    const currentStatus = window.lumiDesktop
      ? await daemonApi.getHostStatus().catch(() => null)
      : null;
    const shouldUseWsl =
      Boolean(window.lumiDesktop) &&
      (savedTarget === "wsl" || (!savedTarget && currentStatus?.activeTarget === "wsl"));
    if (shouldUseWsl) {
      const targetDistro = savedDistro ?? currentStatus?.activeDistro ?? null;
      setSwitchingHost(true);
      try {
        let st: HostStatusInfo | null = null;
        let lastErr: unknown = null;
        for (let attempt = 0; attempt < 2; attempt += 1) {
          try {
            st = await daemonApi.switchHost("wsl", targetDistro);
            break;
          } catch (err) {
            lastErr = err;
            if (attempt === 0) {
              await new Promise((r) => setTimeout(r, 1500));
            }
          }
        }
        if (st) {
          setHostStatus(st);
          setExecutionTarget(st.activeTarget);
          setWslDistro(st.activeDistro);
          window.localStorage.setItem(EXEC_TARGET_KEY, st.activeTarget);
          if (st.activeDistro) window.localStorage.setItem(EXEC_DISTRO_KEY, st.activeDistro);
          await refreshBootstrap();
        } else {
          // 绝不静默切回 Windows 本机（会导致工作区/默认运行时错乱），保留 WSL 偏好并提示重试
          setExecutionTarget("wsl");
          setDaemonError(
            lastErr instanceof Error
              ? `WSL 后台服务启动超时：${lastErr.message}`
              : "WSL 后台服务未就绪，请点击重试连接",
          );
        }
      } finally {
        setSwitchingHost(false);
      }
      return;
    }
    await refreshBootstrap();
  }, [refreshBootstrap]);

  // 首次启动若上次记住的环境是 WSL，自动连回 WSL 原生 Daemon（绝不静默回退到 Windows）
  const hostInitRef = useRef(false);
  useEffect(() => {
    if (hostInitRef.current) return;
    hostInitRef.current = true;
    void connectPreferredHostAndBootstrap();
  }, [connectPreferredHostAndBootstrap]);

  const handleSelectExecutionTarget = async (target: ExecutionTarget, distro?: string | null) => {
    if (switchingHost) return;
    setSwitchingHost(true);
    clearAllLiveRuns();
    try {
      const nextDistro = distro ?? wslDistro ?? hostStatus?.wsl.defaultDistro ?? null;
      if (window.lumiDesktop) {
        const st = await daemonApi.switchHost(target, nextDistro);
        setHostStatus(st);
        setExecutionTarget(st.activeTarget);
        setWslDistro(st.activeDistro);
        window.localStorage.setItem(EXEC_TARGET_KEY, st.activeTarget);
        if (st.activeDistro) window.localStorage.setItem(EXEC_DISTRO_KEY, st.activeDistro);
      } else {
        setExecutionTarget(target);
      }
      setSelectedWsId(null);
      setSelectedSessionId(null);
      await refreshBootstrap();
    } catch (err) {
      showToast(err instanceof Error ? err.message : "切换环境失败");
    } finally {
      setSwitchingHost(false);
    }
  };

  const refreshWorkspaceContext = useCallback(
    async (wsId: string, forceMediaRefresh = false) => {
      const [sesRes, mediaRes] = await Promise.all([
        daemonApi.listSessions(wsId),
        daemonApi.listWorkspaceMedia(wsId, forceMediaRefresh),
      ]);
      setSessionsByWs((prev) => ({ ...prev, [wsId]: sesRes.sessions }));
      setMediaItems(mediaRes.items);
      void refreshLocalApprovals(wsId);
      return sesRes.sessions;
    },
    [refreshLocalApprovals],
  );

  useEffect(() => {
    if (!selectedWsId) return;
    const ws = workspacesRef.current.find((w) => w.id === selectedWsId);
    if (ws) {
      setActiveProvider(ws.defaultModel.provider);
      setActiveModelId(
        defaultRuntimeRef.current.engineKind === "pi" && defaultRuntimeRef.current.modelId
          ? defaultRuntimeRef.current.modelId
          : ws.defaultModel.modelId,
      );
    }
    void refreshWorkspaceContext(selectedWsId).then((list) => {
      setSelectedSessionId((prev) => {
        const targetSes = (prev ? list.find((s) => s.id === prev) : null) ?? list[0] ?? null;
        const resolvedEngine =
          targetSes?.engineKind ?? ws?.defaultEngine ?? defaultRuntimeRef.current.engineKind;
        if (resolvedEngine) setActiveEngine(resolvedEngine);
        return targetSes?.id ?? null;
      });
    });
  }, [selectedWsId, refreshWorkspaceContext]);

  useEffect(() => {
    if (!selectedSessionId) {
      setMessages([]);
      setRuntimeState(null);
      return;
    }
    let cancelled = false;
    void daemonApi.listMessages(selectedSessionId).then((res) => {
      if (cancelled) return;
      setMessages(res.messages);
    });
    return () => {
      cancelled = true;
    };
  }, [selectedSessionId]);

  // 切换会话或运行时后，拉取该运行时真实的模型列表、effort 档位与上下文占用（后端已走持久化目录缓存秒回）
  useEffect(() => {
    if (!selectedSessionId) {
      setRuntimeState(null);
      return;
    }
    if (skipNextRuntimeFetchRef.current) {
      skipNextRuntimeFetchRef.current = false;
      return;
    }
    let cancelled = false;
    const cachedCatalog = runtimeCatalogsRef.current[activeEngine];
    if (cachedCatalog && cachedCatalog.models.length > 0) {
      setRuntimeState((prev) => (prev?.engineKind === activeEngine ? prev : cachedCatalog));
    }
    setLoadingRuntimeState(true);
    void daemonApi
      .getSessionRuntimeState(selectedSessionId, activeEngine)
      .then((st) => {
        if (cancelled) return;
        setRuntimeState(st);
        if (st.models.length > 0) {
          setRuntimeCatalogs((prev) => ({ ...prev, [st.engineKind]: st }));
        }
        // 重启后后端内存态清空，若当前外部运行时停在 default，则自动恢复用户上次或默认配置的模型/深度
        if (activeEngine !== "pi" && (!st.currentModel || st.currentModel === "default")) {
          const savedPref = readSavedRuntimePreference().models?.[activeEngine];
          const defRt = defaultRuntimeRef.current;
          const wantedModel =
            savedPref?.model && savedPref.model !== "default"
              ? savedPref.model
              : defRt.engineKind === activeEngine && defRt.modelId && defRt.modelId !== "default"
                ? defRt.modelId
                : undefined;
          const wantedEffort = savedPref?.effort;
          const modelValid =
            wantedModel &&
            (st.models.length === 0 || st.models.some((m) => m.value === wantedModel));
          const effortValid =
            wantedEffort &&
            (st.efforts.length === 0 || st.efforts.some((e) => e.value === wantedEffort));
          if (modelValid || effortValid) {
            void daemonApi
              .updateSessionRuntimeState(selectedSessionId, {
                engineKind: activeEngine,
                ...(modelValid ? { model: wantedModel } : {}),
                ...(effortValid ? { effort: wantedEffort } : {}),
              })
              .then((updated) => {
                if (!cancelled) setRuntimeState(updated);
              })
              .catch(() => {});
          }
        }
      })
      .catch(() => {
        if (!cancelled && !cachedCatalog) setRuntimeState(null);
      })
      .finally(() => {
        if (!cancelled) setLoadingRuntimeState(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedSessionId, activeEngine]);

  const handleUpdateRuntimeOption = async (
    targetEngine: EngineKind,
    patch: { model?: string; effort?: string },
  ) => {
    if (!selectedSessionId) return;
    if (targetEngine === "pi" && patch.model) {
      setActiveModelId(patch.model);
      setRuntimeState((prev) => (prev ? { ...prev, currentModel: patch.model ?? null } : prev));
      return;
    }
    // 乐观更新，界面 0ms 响应
    writeSavedRuntimePreference({
      engineKind: targetEngine,
      modelForEngine: {
        engineKind: targetEngine,
        ...(patch.model !== undefined ? { model: patch.model } : {}),
        ...(patch.effort !== undefined ? { effort: patch.effort } : {}),
      },
    });
    setRuntimeState((prev) => {
      const base = prev?.engineKind === targetEngine ? prev : runtimeCatalogs[targetEngine];
      if (!base) return prev;
      return {
        ...base,
        ...(patch.model !== undefined ? { currentModel: patch.model } : {}),
        ...(patch.effort !== undefined ? { currentEffort: patch.effort } : {}),
      };
    });
    try {
      const updated = await daemonApi.updateSessionRuntimeState(selectedSessionId, {
        engineKind: targetEngine,
        ...patch,
      });
      setRuntimeState(updated);
      if (updated.models.length > 0) {
        setRuntimeCatalogs((prev) => ({ ...prev, [updated.engineKind]: updated }));
      }
    } catch (err) {
      setSessionActionNotice(
        selectedSessionId,
        err instanceof Error ? err.message : "切换模型配置失败",
      );
    }
  };

  const handleSelectEngineAndModel = async (targetEngine: EngineKind, modelValue: string) => {
    writeSavedRuntimePreference({
      engineKind: targetEngine,
      modelForEngine: { engineKind: targetEngine, model: modelValue },
    });
    if (targetEngine !== activeEngine) {
      skipNextRuntimeFetchRef.current = true;
      setActiveEngine(targetEngine);
    }
    if (targetEngine === "pi") {
      setActiveModelId(modelValue);
      const base = runtimeCatalogs.pi;
      setRuntimeState(
        base
          ? { ...base, currentModel: modelValue }
          : {
              engineKind: "pi",
              supportsSteer: true,
              currentModel: modelValue,
              models: [],
              currentEffort: null,
              efforts: [],
              contextUsedTokens: 0,
              contextWindowTokens: 160_000,
              contextPercent: 0,
            },
      );
      return;
    }
    await handleUpdateRuntimeOption(targetEngine, {
      ...(modelValue !== "default" ? { model: modelValue } : {}),
    });
  };

  useEffect(() => {
    const matched = providers.find((p) => p.provider === settingsProvider);
    if (matched) {
      setSettingsBaseUrl(matched.baseUrl);
      setSettingsModel(matched.defaultModel);
      setSettingsApiKey("");
    }
  }, [settingsProvider, providers]);

  const availableEngines = useMemo<Partial<Record<EngineKind, boolean>>>(() => {
    const map: Partial<Record<EngineKind, boolean>> = { pi: true };
    for (const cli of health?.cliEngines ?? []) {
      map[cli.kind] = cli.available;
    }
    return map;
  }, [health]);

  const handleChangeDefaultRuntime = useCallback(
    async (next: DefaultRuntimeConfig) => {
      try {
        const saved = await daemonApi.setDefaultRuntime(next);
        setDefaultRuntime(saved);
        setWorkspaces((prev) =>
          prev.map((w) => ({
            ...w,
            defaultEngine: saved.engineKind,
            ...(saved.engineKind === "pi" && saved.modelId
              ? { defaultModel: { ...w.defaultModel, modelId: saved.modelId } }
              : {}),
          })),
        );
        setActiveEngine(saved.engineKind);
        writeSavedRuntimePreference({
          engineKind: saved.engineKind,
          ...(saved.modelId
            ? { modelForEngine: { engineKind: saved.engineKind, model: saved.modelId } }
            : {}),
        });
        if (saved.engineKind === "pi" && saved.modelId) {
          setActiveModelId(saved.modelId);
        }
        showToast("已更新默认运行时");
      } catch (err) {
        showToast(err instanceof Error ? err.message : "保存默认运行时失败");
      }
    },
    [showToast],
  );

  const selectSession = (wsId: string, sessionId: string) => {
    setSelectedWsId(wsId);
    setSelectedSessionId(sessionId);
    const target = (sessionsByWs[wsId] ?? []).find((s) => s.id === sessionId);
    if (target?.engineKind) {
      setActiveEngine(target.engineKind);
    }
    setSessionUnreadStatus((prev) => {
      if (!(sessionId in prev)) return prev;
      const next = { ...prev };
      delete next[sessionId];
      return next;
    });
  };

  const handleRenameSession = async (sessionId: string, title: string) => {
    try {
      const { session } = await daemonApi.updateSession(sessionId, { title });
      setSessionsByWs((prev) => {
        const list = prev[session.workspaceId] ?? [];
        return {
          ...prev,
          [session.workspaceId]: list.map((s) => (s.id === session.id ? session : s)),
        };
      });
    } catch (err) {
      showToast(err instanceof Error ? err.message : "重命名失败");
    }
  };

  const handleTogglePinSession = async (sessionId: string, pinned: boolean) => {
    try {
      const { session } = await daemonApi.updateSession(sessionId, { pinned });
      const res = await daemonApi.listSessions(session.workspaceId);
      setSessionsByWs((prev) => ({ ...prev, [session.workspaceId]: res.sessions }));
    } catch (err) {
      showToast(err instanceof Error ? err.message : "置顶操作失败");
    }
  };

  const handleDeleteSession = async (sessionId: string) => {
    try {
      await daemonApi.deleteSession(sessionId);
      unsubBySessionRef.current[sessionId]?.();
      delete unsubBySessionRef.current[sessionId];
      delete pendingCancelBySessionRef.current[sessionId];
      clearSessionLiveRun(sessionId);
      updateSessionQueuedPrompts(sessionId, () => []);
      setSessionActionNotice(sessionId, null);
      if (selectedWsId) {
        const res = await daemonApi.listSessions(selectedWsId);
        setSessionsByWs((prev) => ({ ...prev, [selectedWsId]: res.sessions }));
        if (selectedSessionId === sessionId) {
          setSelectedSessionId(res.sessions[0]?.id ?? null);
        }
      }
      setSessionUnreadStatus((prev) => {
        if (!(sessionId in prev)) return prev;
        const next = { ...prev };
        delete next[sessionId];
        return next;
      });
    } catch (err) {
      showToast(err instanceof Error ? err.message : "删除对话失败");
    }
  };

  const handleSignOutAll = useCallback(async () => {
    clearAllLiveRuns();
    resetChatEphemeralState();
    setExtraCloudWorkspaces([]);
    setSelectedCloudWsId(null);
    window.localStorage.removeItem(CLOUD_WS_KEY);
    setCloudQuota(null);
    setCloudCustomSkills([]);
    setMessages([]);
    setLocalApprovals([]);
    setSessionUnreadStatus({});
    clearSlashSkillsCache();
    await daemonApi.signOutLumiAccount();
    await refreshBootstrap();
  }, [clearAllLiveRuns, resetChatEphemeralState, refreshBootstrap]);

  const handleCreateSession = async (wsId: string) => {
    const currentList = sessionsByWs[wsId] ?? [];
    const targetEngine = defaultRuntime.engineKind;
    const res = await daemonApi.createSession(wsId, `对话 ${currentList.length + 1}`, targetEngine);
    setSessionsByWs((prev) => ({ ...prev, [wsId]: [res.session, ...(prev[wsId] ?? [])] }));
    setSelectedWsId(wsId);
    setSelectedSessionId(res.session.id);
    setActiveEngine(targetEngine);
    if (targetEngine === "pi" && defaultRuntime.modelId) {
      setActiveModelId(defaultRuntime.modelId);
    } else if (targetEngine !== "pi" && defaultRuntime.modelId) {
      void daemonApi
        .updateSessionRuntimeState(res.session.id, {
          engineKind: targetEngine,
          model: defaultRuntime.modelId,
        })
        .then((st) => setRuntimeState(st))
        .catch(() => {});
    }
    setActiveView("chat");
  };

  const createWorkspaceAndSelect = async (payload: {
    name: string;
    brandTag: string;
    rootDir: string;
    defaultEngine?: EngineKind;
  }) => {
    if (selectedCloudWsId) {
      const { workspace, sessions } = await daemonApi.ensureCloudWorkspace({
        cloudWorkspaceId: selectedCloudWsId,
        name: activeCloudWorkspace?.name ?? payload.name,
        rootDir: payload.rootDir,
        defaultEngine: payload.defaultEngine ?? activeEngine,
        defaultModel: { provider: activeProvider, modelId: activeModelId },
      });
      setWorkspaces((prev) =>
        prev.some((w) => w.id === workspace.id)
          ? prev.map((w) => (w.id === workspace.id ? workspace : w))
          : [workspace, ...prev],
      );
      setSessionsByWs((prev) => ({ ...prev, [workspace.id]: sessions }));
      if (sessions[0]) selectSession(workspace.id, sessions[0].id);
      setActiveView("chat");
      return;
    }
    const res = await daemonApi.createWorkspace({
      name: payload.name,
      brandTag: payload.brandTag,
      rootDir: payload.rootDir,
      defaultEngine: payload.defaultEngine ?? activeEngine,
      defaultModel: { provider: activeProvider, modelId: activeModelId },
    });
    setWorkspaces((prev) => [res.workspace, ...prev]);
    setSessionsByWs((prev) => ({ ...prev, [res.workspace.id]: [res.defaultSession] }));
    selectSession(res.workspace.id, res.defaultSession.id);
    setActiveView("chat");
  };

  const canSteerActiveRun = Boolean(
    activeRunId &&
      !activeRunId.startsWith("pending_") &&
      (activeRunEngine === "pi" || activeRunEngine === "acp-codex"),
  );

  const handleCancelActiveRun = useCallback(() => {
    if (!selectedSessionId || !activeRunId) return;
    if (activeRunId.startsWith("pending_")) {
      pendingCancelBySessionRef.current[selectedSessionId] = true;
      return;
    }
    void daemonApi.cancelRun(activeRunId);
  }, [selectedSessionId, activeRunId]);

  const startTurnImmediately = async (text: string, explicitSessionId?: string) => {
    const targetSessionId = explicitSessionId ?? selectedSessionId;
    if (!targetSessionId) return;
    const targetWsId =
      Object.entries(sessionsByWs).find(([, list]) =>
        list.some((s) => s.id === targetSessionId),
      )?.[0] ?? selectedWsId;
    const sessionEngine =
      targetWsId && targetSessionId !== selectedSessionId
        ? (sessionsByWs[targetWsId]?.find((s) => s.id === targetSessionId)?.engineKind ??
          activeEngine)
        : activeEngine;
    const turnEngine = sessionEngine;
    const now = Date.now();
    const optimisticRunId = `pending_${now}`;
    const optimisticMsgId = -now;

    lastUserPromptRef.current[targetSessionId] = text;
    pendingCancelBySessionRef.current[targetSessionId] = false;
    setSessionActionNotice(targetSessionId, null);

    // 乐观更新：按下发送 0ms 立即展示用户气泡与运行态（按会话隔离，切会话不串台）
    const optimisticUserMessage: MessageItem = {
      id: optimisticMsgId,
      sessionId: targetSessionId,
      runId: optimisticRunId,
      role: "user",
      contentText: text,
      createdAt: now,
    };
    if (targetSessionId === selectedSessionIdRef.current) {
      setMessages((prev) => [...prev, optimisticUserMessage]);
    }
    setLiveRunsBySession((prev) => ({
      ...prev,
      [targetSessionId]: {
        runId: optimisticRunId,
        startedAtMs: now,
        engine: turnEngine,
        streamingText: "",
        streamingThinking: "",
        toolTraces: [],
      },
    }));

    try {
      const { runId } = await daemonApi.startTurn(targetSessionId, {
        prompt: text,
        engineKind: turnEngine,
        model: { provider: activeProvider, modelId: activeModelId },
        executionTarget,
        wslDistro: executionTarget === "wsl" ? (wslDistro ?? undefined) : undefined,
      });
      setLiveRunsBySession((prev) => {
        const cur = prev[targetSessionId];
        if (!cur || cur.runId !== optimisticRunId) return prev;
        return { ...prev, [targetSessionId]: { ...cur, runId } };
      });
      if (targetSessionId === selectedSessionIdRef.current) {
        setMessages((prev) => prev.map((m) => (m.id === optimisticMsgId ? { ...m, runId } : m)));
      }

      if (pendingCancelBySessionRef.current[targetSessionId]) {
        pendingCancelBySessionRef.current[targetSessionId] = false;
        void daemonApi.cancelRun(runId);
      }

      // 建立按会话隔离的 SSE 订阅（用户消息已在乐观更新中展示，无需再发一次多余的 GET /messages）
      unsubBySessionRef.current[targetSessionId]?.();
      let settled = false;
      let pendingTextDelta = "";
      let pendingThinkingDelta = "";
      let flushRafId: number | null = null;
      const flushStreamingDeltas = () => {
        if (flushRafId !== null) {
          window.cancelAnimationFrame(flushRafId);
          flushRafId = null;
        }
        if (!pendingTextDelta && !pendingThinkingDelta) return;
        const textChunk = pendingTextDelta;
        const thinkingChunk = pendingThinkingDelta;
        pendingTextDelta = "";
        pendingThinkingDelta = "";
        setLiveRunsBySession((prev) => {
          const cur = prev[targetSessionId];
          if (!cur || cur.runId !== runId) return prev;
          return {
            ...prev,
            [targetSessionId]: {
              ...cur,
              streamingText: textChunk ? cur.streamingText + textChunk : cur.streamingText,
              streamingThinking: thinkingChunk
                ? cur.streamingThinking + thinkingChunk
                : cur.streamingThinking,
            },
          };
        });
      };
      const scheduleDeltaFlush = () => {
        if (flushRafId !== null) return;
        flushRafId = window.requestAnimationFrame(flushStreamingDeltas);
      };

      const rawUnsub = await daemonApi.subscribeRunEvents(
        runId,
        (ev: LumiRunEvent) => {
          if (ev.type === "text_delta") {
            pendingTextDelta += ev.delta;
            scheduleDeltaFlush();
          } else if (ev.type === "thinking_delta") {
            pendingThinkingDelta += ev.delta;
            scheduleDeltaFlush();
          } else if (ev.type === "tool_start") {
            flushStreamingDeltas();
            setLiveRunsBySession((prev) => {
              const cur = prev[targetSessionId];
              if (!cur || cur.runId !== runId) return prev;
              return {
                ...prev,
                [targetSessionId]: {
                  ...cur,
                  toolTraces: [
                    ...cur.toolTraces,
                    { id: ev.toolCallId, name: ev.toolName, status: "running" },
                  ],
                },
              };
            });
          } else if (ev.type === "tool_end") {
            setLiveRunsBySession((prev) => {
              const cur = prev[targetSessionId];
              if (!cur || cur.runId !== runId) return prev;
              return {
                ...prev,
                [targetSessionId]: {
                  ...cur,
                  toolTraces: cur.toolTraces.map((t) =>
                    t.id === ev.toolCallId
                      ? { ...t, status: ev.isError ? "error" : "ok", summary: ev.summary }
                      : t,
                  ),
                },
              };
            });
          } else if (ev.type === "usage_update") {
            if (targetSessionId === selectedSessionIdRef.current) {
              setRuntimeState((prev) =>
                prev
                  ? {
                      ...prev,
                      contextUsedTokens: ev.usedTokens,
                      contextWindowTokens: ev.windowTokens,
                      contextPercent: ev.percent,
                    }
                  : {
                      engineKind: turnEngine,
                      supportsSteer: turnEngine === "pi" || turnEngine === "acp-codex",
                      currentModel: null,
                      models: [],
                      currentEffort: null,
                      efforts: [],
                      contextUsedTokens: ev.usedTokens,
                      contextWindowTokens: ev.windowTokens,
                      contextPercent: ev.percent,
                    },
              );
            }
          } else if (ev.type === "approval_created") {
            if (targetWsId) {
              void refreshLocalApprovals(targetWsId);
            }
            void window.lumiDesktop?.notify({
              title: "新的待签核卡片",
              body: ev.summary,
            });
          } else if (ev.type === "run_done") {
            settled = true;
            if (flushRafId !== null) {
              window.cancelAnimationFrame(flushRafId);
              flushRafId = null;
            }
            pendingTextDelta = "";
            pendingThinkingDelta = "";
            delete unsubBySessionRef.current[targetSessionId];
            clearSessionLiveRun(targetSessionId, runId);
            if (ev.error) setSessionActionNotice(targetSessionId, ev.error);
            if (
              targetSessionId !== selectedSessionIdRef.current ||
              activeViewRef.current !== "chat"
            ) {
              setSessionUnreadStatus((prev) => ({
                ...prev,
                [targetSessionId]: ev.status === "failed" ? "failed" : "completed",
              }));
            }
            if (targetSessionId === selectedSessionIdRef.current) {
              void daemonApi.listMessages(targetSessionId).then((r) => {
                if (targetSessionId === selectedSessionIdRef.current) {
                  setMessages(r.messages);
                }
              });
            }
            if (targetWsId) {
              void refreshWorkspaceContext(targetWsId);
            }
            // 仅当本轮正常完成且未停在签核态时自动发下一条排队消息；失败/取消/待签核保留队列待用户确认
            const sessionQueue = queuedPromptsBySessionRef.current[targetSessionId] ?? [];
            if (ev.status === "completed" && sessionQueue.length > 0) {
              const [nextItem, ...rest] = sessionQueue;
              updateSessionQueuedPrompts(targetSessionId, () => rest);
              if (nextItem) {
                setTimeout(() => {
                  void startTurnImmediately(nextItem.text, targetSessionId);
                }, 80);
              }
            }
          }
        },
        () => {
          if (settled) return;
          if (flushRafId !== null) {
            window.cancelAnimationFrame(flushRafId);
            flushRafId = null;
          }
          delete unsubBySessionRef.current[targetSessionId];
          clearSessionLiveRun(targetSessionId, runId);
          setSessionActionNotice(
            targetSessionId,
            "与本机后台服务的事件连接中断，已重新拉取最新消息",
          );
          if (targetSessionId === selectedSessionIdRef.current) {
            void daemonApi.listMessages(targetSessionId).then((r) => {
              if (targetSessionId === selectedSessionIdRef.current) {
                setMessages(r.messages);
              }
            });
          }
        },
      );
      unsubBySessionRef.current[targetSessionId] = () => {
        if (flushRafId !== null) {
          window.cancelAnimationFrame(flushRafId);
          flushRafId = null;
        }
        rawUnsub();
      };
    } catch (err) {
      pendingCancelBySessionRef.current[targetSessionId] = false;
      if (targetSessionId === selectedSessionIdRef.current) {
        setMessages((prev) => prev.filter((m) => m.id !== optimisticMsgId));
        setInputText((prev) => (prev.trim() ? prev : text));
      }
      clearSessionLiveRun(targetSessionId);
      setSessionActionNotice(targetSessionId, (err as Error).message);
    }
  };

  const toMentionFromAttachment = useCallback((att: LocalAttachmentItem): MentionOption => {
    if (att.isDirectory || att.kind === "directory") {
      return {
        id: `dir:${att.path}`,
        kind: "directory",
        label: att.name,
        sublabel: att.relativePath,
        insertion: `@${att.relativePath}`,
      };
    }
    if (att.kind === "image" || att.kind === "video") {
      const mediaItem: LocalMediaItem = {
        path: att.path,
        relativePath: att.relativePath,
        name: att.name,
        kind: att.kind,
        sizeBytes: att.sizeBytes,
        modifiedAt: Date.now(),
      };
      return {
        id: `media:${att.path}`,
        kind: "media",
        label: att.name,
        sublabel: att.relativePath,
        mediaKind: att.kind,
        mediaItem,
        sizeBytes: att.sizeBytes,
        insertion: `@${att.relativePath}`,
      };
    }
    return {
      id: `file:${att.path}`,
      kind: "file",
      label: att.name,
      sublabel: att.relativePath,
      sizeBytes: att.sizeBytes,
      insertion: `@${att.relativePath}`,
    };
  }, []);

  const appendAttachments = useCallback(
    (items: LocalAttachmentItem[]) => {
      if (items.length === 0) return;
      const mapped = items.map(toMentionFromAttachment);
      setAttachedMentions((prev) => {
        const next = [...prev];
        for (const m of mapped) {
          if (!next.some((x) => x.id === m.id)) next.push(m);
        }
        return next;
      });
    },
    [toMentionFromAttachment],
  );

  const handleAttachLocalPaths = useCallback(
    async (paths: string[]) => {
      if (!selectedWorkspace || paths.length === 0) return;
      setAttachingFiles(true);
      try {
        const res = await daemonApi.attachLocalPaths(selectedWorkspace.id, paths);
        setWorkspaces((prev) => prev.map((w) => (w.id === res.workspace.id ? res.workspace : w)));
        appendAttachments(res.attachments);
      } catch (err) {
        showToast(err instanceof Error ? err.message : "附加本地路径失败");
      } finally {
        setAttachingFiles(false);
      }
    },
    [appendAttachments, selectedWorkspace, showToast],
  );

  const handleAttachRawFiles = useCallback(
    async (files: File[]) => {
      if (!selectedWorkspace || files.length === 0) return;
      setAttachingFiles(true);
      try {
        const diskPaths: string[] = [];
        const memoryFiles: File[] = [];
        for (const f of files) {
          const nativePath =
            window.lumiDesktop?.getPathForFile(f) || ((f as File & { path?: string }).path ?? "");
          if (nativePath) {
            diskPaths.push(nativePath);
          } else {
            memoryFiles.push(f);
          }
        }

        if (diskPaths.length > 0) {
          const res = await daemonApi.attachLocalPaths(selectedWorkspace.id, diskPaths);
          setWorkspaces((prev) => prev.map((w) => (w.id === res.workspace.id ? res.workspace : w)));
          appendAttachments(res.attachments);
        }

        for (const mf of memoryFiles) {
          const res = await daemonApi.uploadAttachment(selectedWorkspace.id, mf);
          appendAttachments([res.attachment]);
        }
      } catch (err) {
        showToast(err instanceof Error ? err.message : "附加文件失败");
      } finally {
        setAttachingFiles(false);
      }
    },
    [appendAttachments, selectedWorkspace, showToast],
  );

  const handleComposerPaste = useCallback(
    (e: ClipboardEvent<HTMLTextAreaElement>) => {
      const dt = e.clipboardData;
      if (!dt) return;
      const files: File[] = [];
      if (dt.files && dt.files.length > 0) {
        for (const f of Array.from(dt.files)) files.push(f);
      } else if (dt.items) {
        for (const item of Array.from(dt.items)) {
          if (item.kind === "file") {
            const f = item.getAsFile();
            if (f) files.push(f);
          }
        }
      }
      if (files.length === 0) return;
      if (!dt.getData("text/plain")) {
        e.preventDefault();
      }
      void handleAttachRawFiles(files);
    },
    [handleAttachRawFiles],
  );

  const handlePickFiles = useCallback(async () => {
    setAttachMenuOpen(false);
    if (!selectedWorkspace) return;
    if (window.lumiDesktop?.pickFiles) {
      const paths = await window.lumiDesktop.pickFiles();
      if (paths.length > 0) await handleAttachLocalPaths(paths);
      return;
    }
    filePickerFallbackRef.current?.click();
  }, [handleAttachLocalPaths, selectedWorkspace]);

  const handlePickDirectories = useCallback(async () => {
    setAttachMenuOpen(false);
    if (!selectedWorkspace) return;
    if (window.lumiDesktop?.pickDirectories) {
      const paths = await window.lumiDesktop.pickDirectories();
      if (paths.length > 0) await handleAttachLocalPaths(paths);
    } else if (window.lumiDesktop?.pickDirectory) {
      const dir = await window.lumiDesktop.pickDirectory();
      if (dir) await handleAttachLocalPaths([dir]);
    }
  }, [handleAttachLocalPaths, selectedWorkspace]);

  const handleComposerDragEnter = useCallback((e: DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer?.types?.includes("Files")) return;
    e.preventDefault();
    dragDepthRef.current += 1;
    setIsDraggingFiles(true);
  }, []);

  const handleComposerDragOver = useCallback((e: DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer?.types?.includes("Files")) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
  }, []);

  const handleComposerDragLeave = useCallback((e: DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer?.types?.includes("Files")) return;
    e.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setIsDraggingFiles(false);
  }, []);

  const handleComposerDrop = useCallback(
    (e: DragEvent<HTMLDivElement>) => {
      if (!e.dataTransfer?.types?.includes("Files")) return;
      e.preventDefault();
      dragDepthRef.current = 0;
      setIsDraggingFiles(false);
      const files = Array.from(e.dataTransfer.files ?? []);
      if (files.length > 0) {
        void handleAttachRawFiles(files);
      }
    },
    [handleAttachRawFiles],
  );

  const attachMentionItem = (item: MentionOption) => {
    setAttachedMentions((prev) => (prev.some((x) => x.id === item.id) ? prev : [...prev, item]));
    setInputText((prev) => removeAtMentionToken(prev, mentionMatch));
    setMentionOpen(false);
    setMentionMatch(null);
    setMentionActiveIdx(0);
    composerRef.current?.focus();
  };

  const handleSendOrSteer = async (overrideText?: string) => {
    const rawBody = (overrideText ?? inputText).trim();
    const mentionsToSend = overrideText ? [] : attachedMentions;
    if (!rawBody && mentionsToSend.length === 0) return;
    setShowSkillPalette(false);

    const mentionLines: string[] = [];
    const mediaMentions = mentionsToSend.filter((m) => m.kind === "media");
    const fileMentions = mentionsToSend.filter((m) => m.kind === "file");
    const dirMentions = mentionsToSend.filter((m) => m.kind === "directory");
    const accountMentions = mentionsToSend.filter((m) => m.kind === "account");
    const docMentions = mentionsToSend.filter((m) => m.kind === "doc");
    if (mediaMentions.length > 0) {
      mentionLines.push(`引用素材：${mediaMentions.map((m) => m.sublabel).join("、")}`);
    }
    if (fileMentions.length > 0) {
      mentionLines.push(`引用文件：${fileMentions.map((m) => m.sublabel).join("、")}`);
    }
    if (dirMentions.length > 0) {
      mentionLines.push(`引用目录：${dirMentions.map((m) => m.sublabel).join("、")}`);
    }
    if (accountMentions.length > 0) {
      mentionLines.push(
        `目标账号：${accountMentions.map((m) => m.insertion.replace(/^@/, "")).join("、")}`,
      );
    }
    if (docMentions.length > 0) {
      mentionLines.push(`参考文档：${docMentions.map((m) => m.sublabel).join("、")}`);
    }
    const text =
      mentionLines.length > 0
        ? rawBody
          ? `${mentionLines.join("\n")}\n\n${rawBody}`
          : mentionLines.join("\n")
        : rawBody;

    if (activeRunId && selectedSessionId) {
      if (canSteerActiveRun) {
        if (!overrideText) {
          setInputText("");
          setAttachedMentions([]);
        }
        const steerMsgId = -Date.now();
        setMessages((prev) => [
          ...prev,
          {
            id: steerMsgId,
            sessionId: selectedSessionId,
            runId: activeRunId,
            role: "user",
            contentText: text,
            createdAt: Date.now(),
          },
        ]);
        try {
          await daemonApi.steerRun(activeRunId, text);
        } catch (err) {
          setMessages((prev) => prev.filter((m) => m.id !== steerMsgId));
          setSessionActionNotice(selectedSessionId, (err as Error).message);
        }
      } else {
        const currentQueue = queuedPromptsBySessionRef.current[selectedSessionId] ?? [];
        if (currentQueue.length >= MAX_QUEUED_PROMPTS) {
          showToast(`最多排队 ${MAX_QUEUED_PROMPTS} 条消息`);
          return;
        }
        if (!overrideText) {
          setInputText("");
          setAttachedMentions([]);
        }
        updateSessionQueuedPrompts(selectedSessionId, (prev) => [
          ...prev,
          { id: `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`, text },
        ]);
      }
      return;
    }

    if (!overrideText) {
      setInputText("");
      setAttachedMentions([]);
    }
    await startTurnImmediately(text);
  };

  const jumpToChatWithPrompt = (prompt: string) => {
    setActiveView("chat");
    setInputText(prompt);
  };

  const handleSaveProvider = async () => {
    try {
      await daemonApi.saveProvider({
        provider: settingsProvider,
        apiKey: settingsApiKey,
        baseUrl: settingsBaseUrl,
        defaultModel: settingsModel,
      });
      if (lumipathTokenDraft.trim()) {
        await daemonApi.saveLumipathToken(lumipathTokenDraft.trim());
        setLumipathTokenDraft("");
      }
      setActiveProvider(settingsProvider);
      setActiveModelId(settingsModel);
      await refreshBootstrap();
      setSettingsApiKey("");
      showToast("已保存设置");
      setShowSettingsModal(false);
    } catch (err) {
      showToast((err as Error).message);
    }
  };

  const platform = window.lumiDesktop?.platform ?? health?.platform ?? "win32";
  const isWin = platform === "win32";
  const isMac = platform === "darwin";

  const activeSession = selectedSessionId ? (allSessionsMap.get(selectedSessionId) ?? null) : null;
  const skillPopupOpen = (slashQuery !== null || showSkillPalette) && filteredSkills.length > 0;

  const localFileUrlByPath = useCallback(
    (rawPath: string) => {
      if (!selectedWorkspace || !rawPath) return "";
      return `${daemonBase}/api/workspaces/${encodeURIComponent(selectedWorkspace.id)}/media/file?path=${encodeURIComponent(rawPath)}`;
    },
    [daemonBase, selectedWorkspace],
  );

  const localFileUrl = useCallback(
    (item: LocalMediaItem) => localFileUrlByPath(item.path),
    [localFileUrlByPath],
  );

  const indexedVisualMedia = useMemo(
    () =>
      mediaItems
        .filter((m) => m.kind === "video" || m.kind === "image")
        .map((item) => ({
          item,
          nameLower: item.name.toLowerCase(),
          relLower: item.relativePath.toLowerCase(),
        })),
    [mediaItems],
  );

  // 从助手回复中匹配提到的本地产物文件（预建小写索引 + 稳定引用，避免输入时重算与整树重渲染）
  const matchMentionedMedia = useCallback(
    (text: string): LocalMediaItem[] => {
      if (!text || indexedVisualMedia.length === 0) return [];
      const lower = text.toLowerCase();
      const matched: LocalMediaItem[] = [];
      for (const entry of indexedVisualMedia) {
        if (lower.includes(entry.nameLower) || lower.includes(entry.relLower)) {
          matched.push(entry.item);
          if (matched.length >= 12) break;
        }
      }
      return matched;
    },
    [indexedVisualMedia],
  );

  const handlePreviewMedia = useCallback((item: LocalMediaItem) => {
    setInlinePreviewItem(item);
  }, []);

  const handleSelectStarterPrompt = useCallback((prompt: string) => {
    setInputText(prompt);
  }, []);

  const handleApprovalActionStable = useCallback(
    (apr: ApprovalItem, action: "sign" | "reject" | "retry") => {
      void handleLocalApprovalAction(apr, action);
    },
    [handleLocalApprovalAction],
  );

  const handleCollapseRightPane = useCallback(() => {
    setRightOpen(false);
  }, []);

  const handleRefreshMediaManual = useCallback(() => {
    if (selectedWsIdRef.current) {
      void refreshWorkspaceContext(selectedWsIdRef.current, true);
    }
  }, [refreshWorkspaceContext]);

  const handlePickMediaIntoPrompt = useCallback((item: LocalMediaItem) => {
    const opt: MentionOption = {
      id: `media:${item.path}`,
      kind: "media",
      label: item.name,
      sublabel: item.relativePath,
      insertion: `@${item.relativePath}`,
      mediaKind: item.kind,
      mediaItem: item,
    };
    setActiveView("chat");
    setAttachedMentions((prev) => (prev.some((x) => x.id === opt.id) ? prev : [...prev, opt]));
    requestAnimationFrame(() => composerRef.current?.focus());
  }, []);

  const sidebarHandlersRef = useRef({
    selectSession,
    handleCreateSession,
    handleRenameSession,
    handleTogglePinSession,
    handleDeleteSession,
    handleSignOutAll,
    handleCheckForUpdates,
    handleInstallUpdate,
    selectedCloudWsId,
  });
  sidebarHandlersRef.current = {
    selectSession,
    handleCreateSession,
    handleRenameSession,
    handleTogglePinSession,
    handleDeleteSession,
    handleSignOutAll,
    handleCheckForUpdates,
    handleInstallUpdate,
    selectedCloudWsId,
  };

  const handleToggleLeftSidebar = useCallback(() => setLeftOpen(false), []);
  const handleNewCloudWorkspace = useCallback(() => {
    setOnboardingTargetWsId(null);
    setActiveView("onboarding");
  }, []);
  const handleOpenWorkspaceOnboarding = useCallback(() => {
    setOnboardingTargetWsId(sidebarHandlersRef.current.selectedCloudWsId);
    setActiveView("onboarding");
  }, []);
  const handleOpenWorkspaceSettings = useCallback(() => {
    setSettingsInitialTab("general");
    setActiveView("settings");
  }, []);
  const handleSidebarSelectSession = useCallback(
    (wsId: string, sid: string) => sidebarHandlersRef.current.selectSession(wsId, sid),
    [],
  );
  const handleSidebarCreateSession = useCallback(
    (wsId: string) => void sidebarHandlersRef.current.handleCreateSession(wsId),
    [],
  );
  const handleSidebarRenameSession = useCallback(
    (sid: string, title: string) => sidebarHandlersRef.current.handleRenameSession(sid, title),
    [],
  );
  const handleSidebarTogglePinSession = useCallback(
    (sid: string, pinned: boolean) =>
      sidebarHandlersRef.current.handleTogglePinSession(sid, pinned),
    [],
  );
  const handleSidebarDeleteSession = useCallback(
    (sid: string) => sidebarHandlersRef.current.handleDeleteSession(sid),
    [],
  );
  const handleOpenLogin = useCallback(() => {
    setOnboardingStep(1);
    setShowOnboarding(true);
  }, []);
  const handleOpenRuntimeWizard = useCallback(() => {
    setOnboardingStep(3);
    setShowOnboarding(true);
  }, []);
  const handleOpenLocalSettings = useCallback(() => setShowSettingsModal(true), []);
  const handleSidebarSignOut = useCallback(() => {
    void sidebarHandlersRef.current.handleSignOutAll();
  }, []);
  const handleSidebarCheckUpdates = useCallback(() => {
    void sidebarHandlersRef.current.handleCheckForUpdates();
  }, []);
  const handleSidebarInstallUpdate = useCallback(() => {
    void sidebarHandlersRef.current.handleInstallUpdate();
  }, []);
  const handleOpenReleaseUrl = useCallback((url: string) => {
    void window.lumiDesktop?.openExternal(url);
  }, []);

  const activeSessionsList = selectedWsId
    ? (sessionsByWs[selectedWsId] ?? EMPTY_SESSIONS)
    : EMPTY_SESSIONS;

  return (
    <TooltipProvider delayDuration={300}>
      <div className="flex h-screen w-screen overflow-hidden bg-background text-foreground">
        {/* 左侧栏（1:1 还原 x-lumi-agent/apps/web/src/components/layout/sidebar.tsx） */}
        {leftOpen && (
          <WorkspaceSidebar
            isMac={isMac}
            activeView={activeView}
            onChangeView={setActiveView}
            onToggleSidebar={handleToggleLeftSidebar}
            cloudWorkspaces={cloudWorkspaces}
            selectedCloudWsId={selectedCloudWsId}
            cloudSignedIn={Boolean(lumiAccount?.signedIn)}
            cloudCanWrite={cloudRole !== "viewer"}
            quota={cloudQuota}
            theme={theme}
            onChangeTheme={setTheme}
            onSelectCloudWorkspace={handleSelectCloudWs}
            onNewCloudWorkspace={handleNewCloudWorkspace}
            onOpenWorkspaceOnboarding={handleOpenWorkspaceOnboarding}
            onOpenWorkspaceSettings={handleOpenWorkspaceSettings}
            activeWorkspaceId={selectedWsId}
            sessions={activeSessionsList}
            selectedSessionId={selectedSessionId}
            runningSessionIds={runningSessionIds}
            sessionUnreadStatus={sessionUnreadStatus}
            accountEmail={lumiAccount?.user?.email ?? null}
            onSelectSession={handleSidebarSelectSession}
            onCreateSession={handleSidebarCreateSession}
            onRenameSession={handleSidebarRenameSession}
            onTogglePinSession={handleSidebarTogglePinSession}
            onDeleteSession={handleSidebarDeleteSession}
            onOpenLogin={handleOpenLogin}
            onOpenRuntimeWizard={handleOpenRuntimeWizard}
            onOpenLocalSettings={handleOpenLocalSettings}
            onSignOut={handleSidebarSignOut}
            updateStatus={updateStatus}
            onCheckForUpdates={handleSidebarCheckUpdates}
            onInstallUpdate={handleSidebarInstallUpdate}
            onOpenUpdateReleaseUrl={handleOpenReleaseUrl}
          />
        )}

        {/* 右侧主画布（去掉黑条 Tab Bar，1:1 还原云端 Lumi 纯净单行顶栏 + 白底主区） */}
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden bg-background">
          {daemonError && (
            <div className="flex items-center justify-between border-b border-border bg-[var(--status-err-bg)] px-4 py-1.5 text-xs text-[var(--status-err-fg)]">
              <span>{daemonError}</span>
              <button
                type="button"
                onClick={() => void connectPreferredHostAndBootstrap()}
                className="rounded border border-current px-2 py-0.5 font-medium"
              >
                重试连接
              </button>
            </div>
          )}

          {/* 当非对话页且左侧栏收起时，保留极简展开按钮 + 拖动条 */}
          {isNonChatPage && !leftOpen && (
            <div
              className={`titlebar-drag flex h-11 shrink-0 items-center gap-2 border-b border-border/60 bg-background px-3 ${
                isWin ? "pr-[142px]" : ""
              } ${isMac ? "pl-[76px]" : ""}`}
            >
              <button
                type="button"
                onClick={() => setLeftOpen(true)}
                title="展开侧边栏"
                className="titlebar-no-drag grid size-7 cursor-pointer place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                <PanelLeft className="size-4" />
              </button>
            </div>
          )}

          <div className="flex min-h-0 flex-1">
            {/* 主视图路由 */}
            {needsCloudSignIn && !lumiAccount?.signedIn ? (
              <main className="flex flex-1 items-center justify-center bg-background p-8">
                <div className="soft-card flex flex-col items-center border border-border px-10 py-8 text-center">
                  <LumiLogo size="md" />
                  <h3 className="mt-3 text-base font-semibold text-foreground">先登录 Lumi 账号</h3>
                  <button
                    type="button"
                    onClick={() => {
                      setOnboardingStep(1);
                      setShowOnboarding(true);
                    }}
                    className="mt-4 cursor-pointer rounded-lg bg-primary px-4 py-2 text-xs font-semibold text-primary-foreground hover:opacity-90"
                  >
                    登录 Lumi
                  </button>
                </div>
              </main>
            ) : activeView === "onboarding" ? (
              <main className="flex min-w-0 flex-1 flex-col overflow-y-auto bg-background">
                <WebOnboardingView
                  key={onboardingTargetWsId ?? "new"}
                  identity={null}
                  existingWorkspaces={cloudWorkspaces}
                  initialWorkspaceId={onboardingTargetWsId}
                  onWorkspaceCreated={handleCloudWsCreated}
                  onWorkspaceRenamed={handleCloudWsRenamed}
                  onCompleted={(wsId) => {
                    handleSelectCloudWs(wsId);
                    void refreshBootstrap();
                  }}
                  onExit={() => setActiveView("ops")}
                  onGoNewTask={() => setActiveView("chat")}
                  onGoAssets={() => setActiveView("assets")}
                  onGoAccounts={() => setActiveView("accounts")}
                  onToast={showToast}
                />
              </main>
            ) : activeView === "ops" ? (
              <main className="flex min-w-0 flex-1 flex-col overflow-hidden bg-background">
                <WebOpsView
                  identity={null}
                  role={cloudRole}
                  workspaceId={selectedCloudWsId}
                  onCreatePost={async (prompt) => {
                    if (!selectedWsId) {
                      jumpToChatWithPrompt(prompt);
                      return true;
                    }
                    try {
                      const titleHint =
                        prompt.replace(/\s+/g, " ").trim().slice(0, 28) || "新建发布";
                      const targetEngine = defaultRuntime.engineKind;
                      const { session } = await daemonApi.createSession(
                        selectedWsId,
                        titleHint,
                        targetEngine,
                      );
                      setSessionsByWs((prev) => ({
                        ...prev,
                        [selectedWsId]: [session, ...(prev[selectedWsId] ?? [])],
                      }));
                      const { runId } = await daemonApi.startTurn(session.id, {
                        prompt,
                        engineKind: targetEngine,
                        model: {
                          provider: activeProvider,
                          modelId:
                            targetEngine === "pi" && defaultRuntime.modelId
                              ? defaultRuntime.modelId
                              : activeModelId,
                        },
                        executionTarget,
                        wslDistro: executionTarget === "wsl" ? (wslDistro ?? undefined) : undefined,
                      });
                      void daemonApi
                        .subscribeRunEvents(runId, (ev) => {
                          if (ev.type === "run_done") {
                            setSessionUnreadStatus((prev) => ({
                              ...prev,
                              [session.id]: ev.status === "failed" ? "failed" : "completed",
                            }));
                            void refreshWorkspaceContext(selectedWsId);
                          }
                        })
                        .catch(() => {});
                      showToast("已交给 Lumi 处理");
                      return true;
                    } catch (err) {
                      showToast(err instanceof Error ? err.message : "提交发布任务失败");
                      return false;
                    }
                  }}
                  onPrefillNewTask={jumpToChatWithPrompt}
                  onGoAccounts={() => setActiveView("accounts")}
                  onToast={showToast}
                />
              </main>
            ) : activeView === "data" ? (
              <main className="flex min-w-0 flex-1 flex-col overflow-y-auto bg-background">
                <WebAnalyticsView
                  identity={null}
                  role={cloudRole}
                  workspaceId={selectedCloudWsId}
                  onToast={showToast}
                />
              </main>
            ) : activeView === "assets" ? (
              <main className="flex min-w-0 flex-1 flex-col overflow-hidden bg-background">
                <UnifiedAssetsView
                  cloudWorkspaceId={selectedCloudWsId}
                  cloudWorkspaceName={activeCloudWorkspace?.name ?? null}
                  canWriteKnowledge={cloudRole !== "viewer"}
                  localWorkspace={selectedWorkspace}
                  localMediaItems={mediaItems}
                  onChangeLocalDir={() => void handleChangeLocalDir()}
                  onRefreshLocalMedia={() => {
                    if (selectedWsId) void refreshWorkspaceContext(selectedWsId);
                  }}
                  onSendToChat={jumpToChatWithPrompt}
                  onToast={showToast}
                />
              </main>
            ) : activeView === "accounts" ? (
              <main className="flex min-w-0 flex-1 flex-col overflow-y-auto bg-background">
                <WebAccountsView
                  identity={null}
                  role={cloudRole}
                  workspaceId={selectedCloudWsId}
                  workspaceName={activeCloudWorkspace?.name ?? null}
                  workspaces={cloudWorkspaces}
                  onCreatePost={jumpToChatWithPrompt}
                  onToast={showToast}
                />
              </main>
            ) : activeView === "tasks" ? (
              <main className="flex min-w-0 flex-1 flex-col overflow-hidden bg-background">
                <WebTasksView
                  identity={null}
                  role={"owner" as const}
                  userEmail={lumiAccount?.user?.email ?? null}
                  workspaceId={selectedWsId}
                  defaultRuntime={defaultRuntime}
                  availableEngines={availableEngines}
                  runtimeCatalogs={runtimeCatalogs}
                  onOpenConversation={(sessionId) => {
                    if (selectedWsId && sessionId) {
                      void selectSession(selectedWsId, sessionId);
                    }
                    setActiveView("chat");
                  }}
                  onConversationsChanged={() => {
                    if (selectedWsId) void refreshWorkspaceContext(selectedWsId);
                  }}
                  onOpenNotificationSettings={() => {
                    setSettingsInitialTab("notifications");
                    setActiveView("settings");
                  }}
                  onToast={showToast}
                />
              </main>
            ) : activeView === "settings" ? (
              <main className="flex min-w-0 flex-1 flex-col overflow-hidden bg-background">
                <WebSettingsView
                  identity={null}
                  me={cloudMe}
                  quota={cloudQuota}
                  quotaLoading={cloudQuotaLoading}
                  quotaError={cloudQuotaError}
                  onRefreshQuota={() => void loadCloudQuota(true)}
                  workspaces={cloudWorkspaces}
                  workspaceLimit={10}
                  activeWorkspaceId={selectedCloudWsId}
                  initialTab={settingsInitialTab}
                  defaultRuntime={defaultRuntime}
                  availableEngines={availableEngines}
                  runtimeCatalogs={runtimeCatalogs}
                  onChangeDefaultRuntime={handleChangeDefaultRuntime}
                  onSelectWorkspace={handleSelectCloudWs}
                  onOpenNewWorkspace={() => {
                    setOnboardingTargetWsId(null);
                    setActiveView("onboarding");
                  }}
                  onOpenWorkspaceOnboarding={(wsId) => {
                    setOnboardingTargetWsId(wsId);
                    setActiveView("onboarding");
                  }}
                  onDeleteWorkspace={async (wsId) => {
                    try {
                      await workspacesApi.remove(null, wsId);
                      setExtraCloudWorkspaces((prev) => prev.filter((w) => w.id !== wsId));
                      await refreshBootstrap();
                      showToast("已删除品牌空间");
                      return true;
                    } catch (err) {
                      showToast(err instanceof Error ? err.message : "删除失败");
                      return false;
                    }
                  }}
                  onSignOut={() => {
                    void handleSignOutAll();
                  }}
                  onToast={showToast}
                  updateStatus={updateStatus}
                  onCheckForUpdates={handleSidebarCheckUpdates}
                  onInstallUpdate={handleSidebarInstallUpdate}
                  onOpenUpdateReleaseUrl={handleOpenReleaseUrl}
                  onTenantSwitched={async () => {
                    clearAllLiveRuns();
                    resetChatEphemeralState();
                    setExtraCloudWorkspaces([]);
                    setSelectedCloudWsId(null);
                    window.localStorage.removeItem(CLOUD_WS_KEY);
                    setCloudQuota(null);
                    setCloudCustomSkills([]);
                    setMessages([]);
                    setLocalApprovals([]);
                    setSessionUnreadStatus({});
                    clearSlashSkillsCache();
                    const snap = await daemonApi.syncLumiAccount();
                    setLumiAccount(snap);
                    await refreshBootstrap();
                  }}
                />
              </main>
            ) : (
              /* 对话页（1:1 还原截图：纯白画布 + 顶部会话标题与产物开关 + 纯净消息流 + 底部白底圆角输入框） */
              <main
                onDragEnter={handleComposerDragEnter}
                onDragOver={handleComposerDragOver}
                onDragLeave={handleComposerDragLeave}
                onDrop={handleComposerDrop}
                className="relative flex min-w-0 flex-1 flex-col bg-card"
              >
                {isDraggingFiles && selectedWorkspace && (
                  <div className="pointer-events-none absolute inset-3 z-40 flex items-center justify-center rounded-2xl border-2 border-dashed border-harbor bg-card/85 backdrop-blur-xs">
                    <div className="flex flex-col items-center gap-1.5 text-center">
                      <Paperclip className="size-6 text-harbor" />
                      <span className="text-sm font-medium text-foreground">松开以添加到对话</span>
                    </div>
                  </div>
                )}
                <header
                  className={`titlebar-drag flex h-12 shrink-0 items-center justify-between border-b border-border/60 bg-card px-5 ${
                    isWin && !rightOpen ? "pr-[148px]" : ""
                  } ${isMac && !leftOpen ? "pl-[78px]" : ""}`}
                >
                  <div className="titlebar-no-drag flex min-w-0 items-center gap-2">
                    {!leftOpen && (
                      <button
                        type="button"
                        onClick={() => setLeftOpen(true)}
                        title="展开侧边栏"
                        className="grid size-7 cursor-pointer place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
                      >
                        <PanelLeft className="size-4" />
                      </button>
                    )}
                    <h1 className="truncate text-[14.5px] font-semibold text-foreground">
                      {activeSession?.title ?? "新任务"}
                    </h1>
                  </div>

                  <div className="titlebar-no-drag flex shrink-0 items-center gap-1.5">
                    {!rightOpen && (
                      <button
                        type="button"
                        onClick={() => setRightOpen(true)}
                        title={`展开右侧边栏 (${isMac ? "⌘L" : "Ctrl+L"})`}
                        aria-label="展开右侧边栏"
                        className="flex h-7 cursor-pointer items-center gap-1.5 rounded-lg border border-transparent px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                      >
                        <PanelRight className="size-3.5" />
                        <span className="font-mono tabular-nums">{mediaItems.length}</span>
                      </button>
                    )}
                  </div>
                </header>

                {actionNotice && (
                  <div className="flex items-center justify-between gap-2 border-b border-border bg-[var(--status-warn-bg)] px-5 py-1.5 text-xs text-[var(--status-warn-fg)]">
                    <span className="min-w-0 flex-1 truncate">{actionNotice}</span>
                    <div className="flex shrink-0 items-center gap-2">
                      {!activeRunId &&
                        selectedSessionId &&
                        lastUserPromptRef.current[selectedSessionId] && (
                          <button
                            type="button"
                            onClick={() => {
                              const lastPrompt = lastUserPromptRef.current[selectedSessionId];
                              if (lastPrompt) void startTurnImmediately(lastPrompt);
                            }}
                            className="inline-flex cursor-pointer items-center gap-1 rounded border border-current/40 px-2 py-0.5 text-[11px] font-medium hover:bg-black/5"
                          >
                            <RotateCcw className="size-3" />
                            <span>重试</span>
                          </button>
                        )}
                      {!activeRunId && selectedSessionId && (
                        <button
                          type="button"
                          onClick={() => void startTurnImmediately("请继续完成刚才的任务")}
                          className="cursor-pointer rounded border border-current/40 px-2 py-0.5 text-[11px] font-medium hover:bg-black/5"
                        >
                          继续
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setSessionActionNotice(selectedSessionId, null)}
                        className="cursor-pointer text-xs underline"
                      >
                        关闭
                      </button>
                    </div>
                  </div>
                )}

                <DesktopChatThread
                  messages={messages}
                  activeRunId={activeRunId}
                  runStartedAtMs={activeRunStartedAtMs}
                  streamingThinking={streamingThinking}
                  streamingText={streamingText}
                  toolTraces={toolTraces}
                  welcomeTitle={
                    activeCloudWorkspace
                      ? `${activeCloudWorkspace.name}，今天做什么？`
                      : "今天做什么？"
                  }
                  welcomeSubtitle="使用 @ 引用本地素材、账号或文档，/ 调用运营技能"
                  starterCards={STARTER_CARDS}
                  onSelectStarterPrompt={handleSelectStarterPrompt}
                  matchMentionedMedia={matchMentionedMedia}
                  localFileUrl={localFileUrl}
                  localFileUrlByPath={localFileUrlByPath}
                  onPreviewMedia={handlePreviewMedia}
                  sessionApprovals={currentSessionApprovals}
                  onApprovalUpdated={handleLocalApprovalUpdated}
                  onApprovalAction={handleApprovalActionStable}
                  composerSlot={
                    <div className="relative">
                      <AtMentionPopover
                        open={mentionOpen}
                        query={mentionMatch?.query ?? ""}
                        cloudWorkspaceId={selectedCloudWsId}
                        mediaItems={mediaItems}
                        mediaFileUrl={localFileUrl}
                        selectedIds={new Set(attachedMentions.map((m) => m.id))}
                        activeIndex={mentionActiveIdx}
                        onActiveIndexChange={setMentionActiveIdx}
                        onItemsChange={(next) => {
                          mentionItemsRef.current = next;
                          setMentionActiveIdx((idx) => (idx >= next.length ? 0 : idx));
                        }}
                        onSelect={attachMentionItem}
                        onChooseLocalDir={() => {
                          setMentionOpen(false);
                          setMentionMatch(null);
                          void handleChangeLocalDir();
                        }}
                        onClose={() => {
                          setMentionOpen(false);
                          setMentionMatch(null);
                        }}
                      />

                      {skillPopupOpen && !mentionOpen && (
                        <div className="mx-auto mb-2 max-w-[820px] overflow-hidden rounded-xl border border-border bg-popover shadow-lg">
                          <div className="flex items-center justify-between border-b border-border px-3.5 py-2 text-[11px] text-muted-foreground">
                            <span>运营技能</span>
                            <button
                              type="button"
                              onClick={() => setShowSkillPalette(false)}
                              className="cursor-pointer text-muted-foreground hover:text-foreground"
                            >
                              <X className="size-3.5" />
                            </button>
                          </div>
                          <div className="max-h-56 divide-y divide-border/60 overflow-y-auto">
                            {filteredSkills.map((sk, idx) => (
                              <button
                                key={sk.name}
                                type="button"
                                onMouseEnter={() => setSkillActiveIdx(idx)}
                                onClick={() => {
                                  setInputText(`/${sk.name} `);
                                  setShowSkillPalette(false);
                                  composerRef.current?.focus();
                                }}
                                className={`flex w-full cursor-pointer items-start justify-between gap-3 px-3.5 py-2 text-left transition-colors ${
                                  idx === safeSkillIdx ? "bg-muted" : "hover:bg-muted/70"
                                }`}
                              >
                                <div className="min-w-0">
                                  <div className="font-mono text-xs font-semibold text-tide">
                                    /{sk.name}
                                  </div>
                                  <div className="mt-0.5 line-clamp-1 text-[11.5px] text-muted-foreground">
                                    {sk.description}
                                  </div>
                                </div>
                              </button>
                            ))}
                          </div>
                        </div>
                      )}

                      {queuedPrompts.length > 0 && (
                        <div className="mx-auto mb-2 max-w-[820px] space-y-1">
                          {queuedPrompts.map((item, idx) => (
                            <div
                              key={item.id}
                              className="flex items-center justify-between gap-2 rounded-xl border border-border bg-muted/50 px-3.5 py-1.5 text-xs"
                            >
                              <div className="flex min-w-0 items-center gap-2">
                                <span className="shrink-0 rounded bg-background px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                                  排队 {idx + 1}
                                </span>
                                <span className="truncate text-foreground">{item.text}</span>
                              </div>
                              <div className="flex shrink-0 items-center gap-1">
                                {!activeRunId && selectedSessionId && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      updateSessionQueuedPrompts(selectedSessionId, (prev) =>
                                        prev.filter((q) => q.id !== item.id),
                                      );
                                      void startTurnImmediately(item.text, selectedSessionId);
                                    }}
                                    title="立即发送"
                                    className="cursor-pointer rounded px-1.5 py-0.5 text-[11px] font-medium text-foreground hover:bg-accent"
                                  >
                                    发送
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => {
                                    if (selectedSessionId) {
                                      updateSessionQueuedPrompts(selectedSessionId, (prev) =>
                                        prev.filter((q) => q.id !== item.id),
                                      );
                                    }
                                    setInputText((prev) =>
                                      prev.trim() ? `${prev}\n${item.text}` : item.text,
                                    );
                                    composerRef.current?.focus();
                                  }}
                                  title="放回编辑"
                                  className="cursor-pointer rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
                                >
                                  <CornerUpLeft className="size-3" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    if (selectedSessionId) {
                                      updateSessionQueuedPrompts(selectedSessionId, (prev) =>
                                        prev.filter((q) => q.id !== item.id),
                                      );
                                    }
                                  }}
                                  title="移除"
                                  className="cursor-pointer rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
                                >
                                  <X className="size-3" />
                                </button>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}

                      <div className="mx-auto max-w-[820px] rounded-2xl border border-border bg-card shadow-xs transition-colors focus-within:border-foreground/30">
                        {attachedMentions.length > 0 && (
                          <div className="flex flex-wrap items-center gap-2 border-b border-border/60 px-3.5 pt-3 pb-2.5">
                            {attachedMentions.map((att) => {
                              if (att.kind === "media" && att.mediaItem) {
                                const url = localFileUrl(att.mediaItem);
                                return (
                                  <div
                                    key={att.id}
                                    className="group relative flex items-center gap-2 rounded-xl border border-border bg-muted/40 p-1.5 pr-2"
                                  >
                                    <button
                                      type="button"
                                      onClick={() => setInlinePreviewItem(att.mediaItem ?? null)}
                                      className="flex cursor-pointer items-center gap-2 text-left"
                                    >
                                      {att.mediaKind === "image" ? (
                                        <img
                                          src={url}
                                          alt={att.label}
                                          decoding="async"
                                          className="size-10 shrink-0 rounded-lg object-cover"
                                        />
                                      ) : att.mediaKind === "video" ? (
                                        <div className="relative grid size-10 shrink-0 place-items-center overflow-hidden rounded-lg bg-foreground/90 text-background">
                                          <Film className="size-4 opacity-85" />
                                          <span className="absolute right-0.5 bottom-0.5 grid size-4 place-items-center rounded-full bg-background/90 text-foreground shadow-xs">
                                            <Play className="ml-0.5 size-2.5 fill-current" />
                                          </span>
                                        </div>
                                      ) : (
                                        <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-background text-muted-foreground">
                                          <FileText className="size-4" />
                                        </span>
                                      )}
                                      <div className="min-w-0 max-w-[140px]">
                                        <div className="truncate text-xs font-medium text-foreground">
                                          {att.label}
                                        </div>
                                        <div className="truncate text-[10px] text-muted-foreground">
                                          {att.mediaKind === "video"
                                            ? "本地视频"
                                            : att.mediaKind === "image"
                                              ? "本地图片"
                                              : "本地素材"}
                                        </div>
                                      </div>
                                    </button>
                                    <button
                                      type="button"
                                      aria-label={`移除 ${att.label}`}
                                      onClick={() =>
                                        setAttachedMentions((prev) =>
                                          prev.filter((x) => x.id !== att.id),
                                        )
                                      }
                                      className="cursor-pointer rounded-full p-0.5 text-muted-foreground hover:bg-background hover:text-foreground"
                                    >
                                      <X className="size-3.5" />
                                    </button>
                                  </div>
                                );
                              }
                              return (
                                <span
                                  key={att.id}
                                  title={att.sublabel}
                                  className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-muted/40 px-2.5 py-1 text-xs text-foreground"
                                >
                                  {att.kind === "account" && att.platform ? (
                                    <PlatformIcon platform={att.platform} className="size-3.5" />
                                  ) : att.kind === "directory" ? (
                                    <Folder className="size-3.5 text-harbor" />
                                  ) : (
                                    <FileText className="size-3.5 text-harbor" />
                                  )}
                                  <span className="max-w-[160px] truncate">{att.label}</span>
                                  <button
                                    type="button"
                                    aria-label={`移除 ${att.label}`}
                                    onClick={() =>
                                      setAttachedMentions((prev) =>
                                        prev.filter((x) => x.id !== att.id),
                                      )
                                    }
                                    className="cursor-pointer text-muted-foreground hover:text-foreground"
                                  >
                                    <X className="size-3" />
                                  </button>
                                </span>
                              );
                            })}
                          </div>
                        )}
                        <textarea
                          ref={composerRef}
                          rows={2}
                          spellCheck={false}
                          value={inputText}
                          onPaste={handleComposerPaste}
                          onChange={(e) => {
                            const nextVal = e.target.value;
                            setInputText(nextVal);
                            const matched = detectAtMention(
                              nextVal,
                              e.target.selectionStart ?? nextVal.length,
                            );
                            if (matched) {
                              setMentionMatch(matched);
                              setMentionOpen(true);
                              setMentionActiveIdx(0);
                              setShowSkillPalette(false);
                            } else if (mentionMatch) {
                              setMentionMatch(null);
                              setMentionOpen(false);
                            }
                          }}
                          onKeyDown={(e) => {
                            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                            if (mentionOpen) {
                              const list = mentionItemsRef.current;
                              if (e.key === "ArrowDown") {
                                e.preventDefault();
                                if (list.length > 0) {
                                  setMentionActiveIdx((i) => (i + 1) % list.length);
                                }
                                return;
                              }
                              if (e.key === "ArrowUp") {
                                e.preventDefault();
                                if (list.length > 0) {
                                  setMentionActiveIdx((i) => (i - 1 + list.length) % list.length);
                                }
                                return;
                              }
                              if ((e.key === "Enter" && !e.shiftKey) || e.key === "Tab") {
                                const picked = list[mentionActiveIdx];
                                if (picked) {
                                  e.preventDefault();
                                  attachMentionItem(picked);
                                  return;
                                }
                              }
                              if (e.key === "Escape") {
                                e.preventDefault();
                                setMentionOpen(false);
                                setMentionMatch(null);
                                return;
                              }
                            }
                            if (skillPopupOpen && !mentionOpen) {
                              if (e.key === "ArrowDown") {
                                e.preventDefault();
                                setSkillActiveIdx((i) => (i + 1) % filteredSkills.length);
                                return;
                              }
                              if (e.key === "ArrowUp") {
                                e.preventDefault();
                                setSkillActiveIdx(
                                  (i) => (i - 1 + filteredSkills.length) % filteredSkills.length,
                                );
                                return;
                              }
                              if ((e.key === "Enter" && !e.shiftKey) || e.key === "Tab") {
                                const picked = filteredSkills[safeSkillIdx];
                                if (picked) {
                                  e.preventDefault();
                                  setInputText(`/${picked.name} `);
                                  setShowSkillPalette(false);
                                  return;
                                }
                              }
                              if (e.key === "Escape") {
                                e.preventDefault();
                                setShowSkillPalette(false);
                                return;
                              }
                            }
                            if (e.key === "Escape") {
                              setShowSkillPalette(false);
                            } else if (e.key === "Enter" && !e.shiftKey) {
                              e.preventDefault();
                              setMentionOpen(false);
                              setMentionMatch(null);
                              void handleSendOrSteer();
                            }
                          }}
                          placeholder={
                            !selectedWorkspace
                              ? "请先登录 Lumi 同步品牌空间"
                              : activeRunId
                                ? canSteerActiveRun
                                  ? "输入新要求，按 Enter 插话"
                                  : "输入下一条消息，完成后自动发送"
                                : "输入你的运营需求，支持 @ 引用素材或 / 调用技能…"
                          }
                          disabled={!selectedWorkspace}
                          className="w-full resize-none bg-transparent px-4 pt-3.5 pb-2 text-[14px] leading-relaxed text-foreground placeholder:text-muted-foreground/70 outline-none disabled:opacity-50"
                        />

                        <div className="flex flex-wrap items-center justify-between gap-2 px-3 pt-1 pb-2.5">
                          <div className="flex items-center gap-1 text-xs text-muted-foreground">
                            <button
                              type="button"
                              onClick={() => {
                                setShowSkillPalette(false);
                                setMentionMatch(null);
                                setMentionActiveIdx(0);
                                setMentionOpen((v) => !v);
                                composerRef.current?.focus();
                              }}
                              className="inline-flex cursor-pointer items-center gap-1 rounded-lg px-2 py-1 transition-colors hover:bg-muted hover:text-foreground"
                            >
                              <AtSign className="size-3.5" />
                              <span>引用</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => setShowSkillPalette((v) => !v)}
                              className="inline-flex cursor-pointer items-center gap-1 rounded-lg px-2 py-1 transition-colors hover:bg-muted hover:text-foreground"
                            >
                              <Slash className="size-3.5" />
                              <span>技能</span>
                            </button>
                            {selectedWorkspace && (
                              <>
                                <input
                                  ref={filePickerFallbackRef}
                                  type="file"
                                  multiple
                                  hidden
                                  onChange={(e) => {
                                    const files = Array.from(e.target.files ?? []);
                                    if (files.length > 0) void handleAttachRawFiles(files);
                                    e.target.value = "";
                                  }}
                                />
                                <Popover open={attachMenuOpen} onOpenChange={setAttachMenuOpen}>
                                  <PopoverTrigger asChild>
                                    <button
                                      type="button"
                                      disabled={attachingFiles}
                                      title="添加本地文件或文件夹（支持直接粘贴与拖拽）"
                                      className="inline-flex cursor-pointer items-center gap-1 rounded-lg px-2 py-1 transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50"
                                    >
                                      {attachingFiles ? (
                                        <Loader2 className="size-3.5 animate-spin" />
                                      ) : (
                                        <Paperclip className="size-3.5" />
                                      )}
                                      <span>文件</span>
                                    </button>
                                  </PopoverTrigger>
                                  <PopoverContent align="start" side="top" className="w-44 p-1">
                                    <button
                                      type="button"
                                      onClick={() => void handlePickFiles()}
                                      className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-accent"
                                    >
                                      <FilePlus2 className="size-3.5 text-muted-foreground" />
                                      <span>添加文件</span>
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => void handlePickDirectories()}
                                      className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-accent"
                                    >
                                      <FolderPlus className="size-3.5 text-muted-foreground" />
                                      <span>添加文件夹</span>
                                    </button>
                                    <div className="my-1 h-px bg-border/60" />
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setAttachMenuOpen(false);
                                        void handleChangeLocalDir();
                                      }}
                                      className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                                    >
                                      <FolderOpen className="size-3.5" />
                                      <span>更换工作区目录</span>
                                    </button>
                                  </PopoverContent>
                                </Popover>
                              </>
                            )}
                          </div>

                          <div className="flex items-center gap-1.5">
                            <RuntimeModelPopover
                              activeEngine={activeEngine}
                              activePiModelId={activeModelId}
                              health={health}
                              runtimeState={runtimeState}
                              catalogs={runtimeCatalogs}
                              loadingRuntimeState={loadingRuntimeState}
                              onSelectEngine={(eng) => setActiveEngine(eng)}
                              onSelectModel={(eng, model) =>
                                void handleUpdateRuntimeOption(eng, { model })
                              }
                              onSelectEngineAndModel={(eng, model) =>
                                void handleSelectEngineAndModel(eng, model)
                              }
                              onSelectEffort={(effort) =>
                                void handleUpdateRuntimeOption(activeEngine, { effort })
                              }
                              onRefresh={() => void refreshBootstrap()}
                              fetchModelsForEngine={async (eng, refresh = false) => {
                                const res = await daemonApi
                                  .getRuntimeCatalog({ engineKind: eng, refresh })
                                  .catch(() => null);
                                const st = res?.catalogs[eng] ?? null;
                                if (st && st.models.length > 0) {
                                  setRuntimeCatalogs((prev) => ({ ...prev, [eng]: st }));
                                }
                                return st;
                              }}
                            />

                            {runtimeState &&
                              (runtimeState.contextWindowTokens > 0 ||
                                runtimeState.models.length > 0) && (
                                <ContextRing
                                  percent={runtimeState.contextPercent}
                                  usedTokens={runtimeState.contextUsedTokens}
                                  windowTokens={runtimeState.contextWindowTokens}
                                />
                              )}

                            {activeRunId && !inputText.trim() ? (
                              <button
                                type="button"
                                onClick={handleCancelActiveRun}
                                title="停止"
                                className="flex size-8 cursor-pointer items-center justify-center rounded-full bg-foreground text-background transition hover:opacity-85"
                              >
                                <Square className="size-3 fill-current" />
                              </button>
                            ) : activeRunId && inputText.trim() ? (
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={handleCancelActiveRun}
                                  title="停止"
                                  className="flex size-7 cursor-pointer items-center justify-center rounded-full border border-border text-muted-foreground transition hover:bg-muted hover:text-foreground"
                                >
                                  <Square className="size-2.5 fill-current" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleSendOrSteer()}
                                  className={`flex h-7 cursor-pointer items-center justify-center gap-1 rounded-full px-3 text-xs font-medium transition ${
                                    canSteerActiveRun
                                      ? "bg-tide text-white hover:opacity-90"
                                      : "bg-primary text-primary-foreground hover:opacity-90"
                                  }`}
                                >
                                  <ArrowUp className="size-3.5" />
                                  <span>{canSteerActiveRun ? "插话" : "排队"}</span>
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                disabled={
                                  !selectedWorkspace ||
                                  (!inputText.trim() && attachedMentions.length === 0)
                                }
                                onClick={() => void handleSendOrSteer()}
                                title="发送"
                                className="flex size-8 cursor-pointer items-center justify-center rounded-full bg-foreground text-background transition hover:opacity-85 disabled:bg-muted disabled:text-muted-foreground"
                              >
                                <ArrowUp className="size-4" />
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    </div>
                  }
                />
              </main>
            )}

            {/* 右侧「产物」面板（支持折叠与拖拽调宽） */}
            {rightOpen && !isNonChatPage && (
              <InspectorPane
                workspace={selectedWorkspace}
                mediaItems={mediaItems}
                onToggleCollapse={handleCollapseRightPane}
                onChangeLocalDir={handleChangeLocalDir}
                onRefreshMedia={handleRefreshMediaManual}
                onPickMediaIntoPrompt={handlePickMediaIntoPrompt}
              />
            )}
          </div>
        </div>

        {/* 对话内本地产物卡片弹窗预览 */}
        <Dialog
          open={inlinePreviewItem !== null}
          onOpenChange={(o) => !o && setInlinePreviewItem(null)}
        >
          <DialogContent className="sm:max-w-4xl p-3">
            {inlinePreviewItem && (
              <>
                <div className="flex items-center justify-between gap-2 pr-8">
                  <DialogTitle className="truncate text-sm font-medium">
                    {inlinePreviewItem.name}
                  </DialogTitle>
                </div>
                <div className="flex max-h-[78vh] items-center justify-center overflow-hidden rounded-xl bg-muted/40">
                  {inlinePreviewItem.kind === "video" ? (
                    <video
                      src={localFileUrl(inlinePreviewItem)}
                      controls
                      autoPlay
                      className="max-h-[74vh] w-full rounded-lg bg-black"
                    >
                      <track kind="captions" />
                    </video>
                  ) : inlinePreviewItem.kind === "audio" ? (
                    <audio src={localFileUrl(inlinePreviewItem)} controls className="w-full p-6">
                      <track kind="captions" />
                    </audio>
                  ) : (
                    <img
                      src={localFileUrl(inlinePreviewItem)}
                      alt={inlinePreviewItem.name}
                      className="max-h-[74vh] w-auto object-contain"
                    />
                  )}
                </div>
              </>
            )}
          </DialogContent>
        </Dialog>

        <OnboardingWizard
          open={showOnboarding}
          isWin={isWin}
          initialStep={onboardingStep}
          health={health}
          hostStatus={hostStatus}
          switchingHost={switchingHost}
          lumiAccount={lumiAccount}
          selectedEngine={activeEngine}
          executionTarget={executionTarget}
          wslDistro={wslDistro}
          hasAnyWorkspace={workspaces.length > 0}
          onGoogleSignIn={async (origin) => {
            const res = await daemonApi.signInWithGoogle(origin);
            if (res.ok) {
              await refreshBootstrap();
            }
            return res;
          }}
          onSendEmailCode={async (email, origin) => daemonApi.sendEmailCode(email, origin)}
          onVerifyEmailCode={async (email, code, origin) => {
            const res = await daemonApi.verifyEmailCode(email, code, origin);
            if (res.ok) {
              await refreshBootstrap();
            }
            return res;
          }}
          onSignOut={async () => {
            await daemonApi.signOutLumiAccount();
            await refreshBootstrap();
          }}
          onSyncAccount={async () => {
            const snap = await daemonApi.syncLumiAccount();
            setLumiAccount(snap);
          }}
          onSelectEngine={setActiveEngine}
          onSelectExecutionTarget={(t, d) => void handleSelectExecutionTarget(t, d)}
          onCreateWorkspace={createWorkspaceAndSelect}
          onPickDirectory={async () => (await window.lumiDesktop?.pickDirectory()) ?? null}
          onFinish={() => {
            window.localStorage.setItem(ONBOARDING_DONE_KEY, "1");
            setShowOnboarding(false);
          }}
        />

        <SettingsModal
          open={showSettingsModal}
          isWin={isWin}
          wslAvailable={Boolean(hostStatus?.wsl.available || health?.wsl?.available)}
          wslDistros={hostStatus?.wsl.distros ?? health?.wsl?.distros ?? []}
          executionTarget={executionTarget}
          wslDistro={wslDistro}
          switchingHost={switchingHost}
          onSelectExecutionTarget={(t, d) => void handleSelectExecutionTarget(t, d)}
          providers={providers}
          hasLumipathToken={hasLumipathToken}
          selectedProvider={settingsProvider}
          apiKey={settingsApiKey}
          baseUrl={settingsBaseUrl}
          defaultModel={settingsModel}
          lumipathToken={lumipathTokenDraft}
          onChangeProvider={setSettingsProvider}
          onChangeApiKey={setSettingsApiKey}
          onChangeBaseUrl={setSettingsBaseUrl}
          onChangeDefaultModel={setSettingsModel}
          onChangeLumipathToken={setLumipathTokenDraft}
          onOpenOnboarding={() => {
            setOnboardingStep(1);
            setShowOnboarding(true);
          }}
          onClose={() => setShowSettingsModal(false)}
          onSave={() => void handleSaveProvider()}
        />

        {webToast && (
          <div className="fixed bottom-5 right-5 z-50 rounded-xl border border-border bg-popover px-4 py-2.5 text-xs font-medium text-popover-foreground shadow-lg">
            {webToast}
          </div>
        )}
      </div>
    </TooltipProvider>
  );
}
