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
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Download,
  FileText,
  Film,
  FolderOpen,
  Image as ImageIcon,
  PanelLeft,
  PanelRight,
  Play,
  Plus,
  RefreshCw,
  Slash,
  Square,
  Terminal,
  X,
  XCircle,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PlatformIcon } from "@/components/platform-icon";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  type Workspace as CloudWorkspace,
  type Me,
  type TenantQuota,
  tenantApi,
  workspacesApi,
} from "@/lib/api";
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
import { InspectorPane } from "./components/InspectorPane.tsx";
import { LumiLogo } from "./components/LumiLogo.tsx";
import { SettingsModal } from "./components/Modals.tsx";
import { OnboardingWizard } from "./components/OnboardingWizard.tsx";
import { RichText } from "./components/RichText.tsx";
import { RuntimeModelPopover } from "./components/RuntimeModelPopover.tsx";
import { UnifiedAssetsView } from "./components/UnifiedAssetsView.tsx";
import { type MainViewKind, WorkspaceSidebar } from "./components/WorkspaceSidebar.tsx";
import {
  type ApprovalItem,
  type DaemonHealth,
  daemonApi,
  type HostStatusInfo,
  type LumiCloudAccount,
  type MessageItem,
  type ProviderItem,
  resolveDaemonBaseUrl,
  type SkillItem,
} from "./lib/daemon.ts";

interface ToolTrace {
  id: string;
  name: string;
  status: "running" | "ok" | "error";
  summary?: string;
}

const ONBOARDING_DONE_KEY = "lumi.onboarding.completed.v2";
const THEME_KEY = "lumi.theme.v1";
const EXEC_TARGET_KEY = "lumi.execution.target.v1";
const EXEC_DISTRO_KEY = "lumi.execution.distro.v1";
const CLOUD_WS_KEY = "lumi.cloud.workspace.v1";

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
  // 默认浅色主题（1:1 还原 x-lumi-agent 云端版视觉，可在左下角个人菜单切换深色）
  const [theme, setTheme] = useState<"light" | "dark">(() =>
    window.localStorage.getItem(THEME_KEY) === "dark" ? "dark" : "light",
  );
  const [activeView, setActiveView] = useState<MainViewKind>("chat");
  const [leftOpen, setLeftOpen] = useState(true);
  const [rightOpen, setRightOpen] = useState(true);

  const [showOnboarding, setShowOnboarding] = useState(
    () => window.localStorage.getItem(ONBOARDING_DONE_KEY) !== "1",
  );
  const [onboardingStep, setOnboardingStep] = useState<1 | 2 | 3>(1);
  const [daemonBase, setDaemonBase] = useState("http://127.0.0.1:18700");
  const [inlinePreviewItem, setInlinePreviewItem] = useState<LocalMediaItem | null>(null);
  const [stepsExpanded, setStepsExpanded] = useState(false);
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
  const [hasLumipathToken, setHasLumipathToken] = useState(false);

  const [workspaces, setWorkspaces] = useState<WorkspaceDto[]>([]);
  const [sessionsByWs, setSessionsByWs] = useState<Record<string, SessionDto[]>>({});
  const [selectedWsId, setSelectedWsId] = useState<string | null>(null);
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);

  const [messages, setMessages] = useState<MessageItem[]>([]);
  const [mediaItems, setMediaItems] = useState<LocalMediaItem[]>([]);
  const [localApprovals, setLocalApprovals] = useState<ApprovalItem[]>([]);

  const [activeEngine, setActiveEngine] = useState<EngineKind>("pi");
  const [executionTarget, setExecutionTarget] = useState<ExecutionTarget>(() =>
    window.localStorage.getItem(EXEC_TARGET_KEY) === "wsl" ? "wsl" : "local",
  );
  const [wslDistro, setWslDistro] = useState<string | null>(
    () => window.localStorage.getItem(EXEC_DISTRO_KEY) || null,
  );
  const [activeProvider, setActiveProvider] = useState<ByokProviderId>("openrouter");
  const [activeModelId, setActiveModelId] = useState("deepseek/deepseek-v4.1-flash-1214");
  const [runtimeState, setRuntimeState] = useState<SessionRuntimeState | null>(null);
  const [loadingRuntimeState, setLoadingRuntimeState] = useState(false);

  const [inputText, setInputText] = useState("");
  const [showSkillPalette, setShowSkillPalette] = useState(false);
  const [mentionOpen, setMentionOpen] = useState(false);
  const [mentionMatch, setMentionMatch] = useState<AtMentionMatch | null>(null);
  const [mentionActiveIdx, setMentionActiveIdx] = useState(0);
  const [attachedMentions, setAttachedMentions] = useState<MentionOption[]>([]);
  const mentionItemsRef = useRef<MentionOption[]>([]);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const [activeRunSessionId, setActiveRunSessionId] = useState<string | null>(null);
  const [activeRunEngine, setActiveRunEngine] = useState<EngineKind | null>(null);
  const [queuedPrompts, setQueuedPrompts] = useState<Array<{ id: string; text: string }>>([]);
  const queuedPromptsRef = useRef<Array<{ id: string; text: string }>>([]);
  const [streamingText, setStreamingText] = useState("");
  const [streamingThinking, setStreamingThinking] = useState("");
  const [toolTraces, setToolTraces] = useState<ToolTrace[]>([]);
  const [expandedTools, setExpandedTools] = useState<Record<string, boolean>>({});
  const [actionNotice, setActionNotice] = useState<string | null>(null);

  const [showSettingsModal, setShowSettingsModal] = useState(false);
  const [settingsProvider, setSettingsProvider] = useState<ByokProviderId>("openrouter");
  const [settingsApiKey, setSettingsApiKey] = useState("");
  const [settingsBaseUrl, setSettingsBaseUrl] = useState("");
  const [settingsModel, setSettingsModel] = useState("");
  const [lumipathTokenDraft, setLumipathTokenDraft] = useState("");

  const unsubRef = useRef<(() => void) | null>(null);
  const scrollEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const root = document.documentElement;
    if (theme === "dark") {
      root.classList.add("dark");
    } else {
      root.classList.remove("dark");
    }
    window.localStorage.setItem(THEME_KEY, theme);
    void window.lumiDesktop?.setTheme(theme);
  }, [theme]);

  useEffect(() => {
    void resolveDaemonBaseUrl().then(setDaemonBase);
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
    } else if (st.stage === "unsupported") {
      showToast("开发模式下不执行自动更新");
    } else if (st.stage === "error" && st.error) {
      showToast(st.error);
    }
  };

  const handleInstallUpdate = async () => {
    const bridge = window.lumiDesktop;
    if (!bridge) return;
    if (activeRunId) {
      showToast("请等待当前任务完成或停止后再重启更新");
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

  const handleSelectCloudWs = useCallback((id: string) => {
    setSelectedCloudWsId(id);
    window.localStorage.setItem(CLOUD_WS_KEY, id);
  }, []);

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
        const firstSes = sessions[0]?.id ?? null;
        setSelectedSessionId((prev) =>
          prev && sessions.some((s) => s.id === prev) ? prev : firstSes,
        );
      })
      .catch(() => {});
    void refreshLocalApprovals(activeCloudWorkspace.id);
    return () => {
      cancelled = true;
    };
  }, [lumiAccount?.signedIn, activeCloudWorkspace, refreshLocalApprovals]);

  const handleChangeLocalDir = async () => {
    if (!selectedWsId) return;
    const picked = await window.lumiDesktop?.pickDirectory();
    if (!picked) return;
    try {
      const { workspace } = await daemonApi.updateWorkspace(selectedWsId, { rootDir: picked });
      setWorkspaces((prev) => prev.map((w) => (w.id === workspace.id ? workspace : w)));
      const media = await daemonApi.listWorkspaceMedia(workspace.id);
      setMediaItems(media.items);
      showToast(`已绑定本地素材目录：${workspace.rootDir}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "更换素材目录失败");
    }
  };

  // 发布签核卡只走本机签核；只有在人点击「签字发布」那一步才触发发布执行（不提前上传 OSS）
  const handleLocalApprovalAction = async (
    card: ApprovalItem,
    action: "sign" | "reject" | "retry",
  ) => {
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
  };

  const allSessionsMap = useMemo(() => {
    const map = new Map<string, SessionDto>();
    for (const list of Object.values(sessionsByWs)) {
      for (const s of list) map.set(s.id, s);
    }
    return map;
  }, [sessionsByWs]);

  // `/` 斜杠技能过滤匹配
  const slashQuery = useMemo(() => {
    if (!inputText.startsWith("/")) return null;
    const m = /^\/([a-zA-Z0-9_-]*)$/.exec(inputText);
    return m ? (m[1] ?? "").toLowerCase() : null;
  }, [inputText]);

  const filteredSkills = useMemo(() => {
    const q = slashQuery ?? "";
    if (!q) return skills.slice(0, 10);
    return skills
      .filter((s) => s.name.toLowerCase().includes(q) || s.description.toLowerCase().includes(q))
      .slice(0, 10);
  }, [skills, slashQuery]);

  const refreshBootstrap = useCallback(async () => {
    try {
      const hs = await daemonApi.getHostStatus().catch(() => null);
      if (hs) {
        setHostStatus(hs);
        setExecutionTarget(hs.activeTarget);
        if (hs.activeDistro) setWslDistro(hs.activeDistro);
      }
      const [h, p, wsRes, skl, acc] = await Promise.all([
        daemonApi.getHealth(),
        daemonApi.getProviders(),
        daemonApi.listWorkspaces(),
        daemonApi.listSkills(),
        daemonApi.getLumiAccount(),
      ]);
      setHealth(h);
      if (h.wsl?.defaultDistro && !wslDistro) {
        setWslDistro(h.wsl.defaultDistro);
      }
      setProviders(p.providers);
      setHasLumipathToken(p.hasLumipathToken);
      setWorkspaces(wsRes.workspaces);
      setSkills(skl.skills);
      setLumiAccount(acc);
      setDaemonError(null);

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

      const validSelected =
        selectedWsId && wsRes.workspaces.some((w) => w.id === selectedWsId) ? selectedWsId : null;
      if (!validSelected) {
        const firstWs = wsRes.workspaces[0] ?? null;
        setSelectedWsId(firstWs?.id ?? null);
        const firstSes = firstWs ? (nextMap[firstWs.id]?.[0] ?? null) : null;
        setSelectedSessionId(firstSes?.id ?? null);
      }
    } catch (err) {
      setDaemonError(
        err instanceof Error ? `本机服务尚未启动：${err.message}` : "本机服务尚未启动",
      );
    }
  }, [selectedWsId, wslDistro]);

  // 首次启动若上次记住的环境是 WSL，自动切到 WSL 原生 Daemon
  const hostInitRef = useRef(false);
  useEffect(() => {
    if (hostInitRef.current) return;
    hostInitRef.current = true;
    const savedTarget = window.localStorage.getItem(EXEC_TARGET_KEY);
    const savedDistro = window.localStorage.getItem(EXEC_DISTRO_KEY);
    if (savedTarget === "wsl" && window.lumiDesktop) {
      void daemonApi
        .switchHost("wsl", savedDistro)
        .then((st) => {
          setHostStatus(st);
          setExecutionTarget(st.activeTarget);
          setWslDistro(st.activeDistro);
        })
        .catch(async () => {
          const fallback = await daemonApi.switchHost("local").catch(() => null);
          if (fallback) {
            setHostStatus(fallback);
            setExecutionTarget(fallback.activeTarget);
          }
        })
        .finally(() => void refreshBootstrap());
    } else {
      void refreshBootstrap();
    }
  }, [refreshBootstrap]);

  const handleSelectExecutionTarget = async (target: ExecutionTarget, distro?: string | null) => {
    if (switchingHost) return;
    setSwitchingHost(true);
    setActionNotice(null);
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
      setActionNotice(err instanceof Error ? err.message : "切换环境失败");
    } finally {
      setSwitchingHost(false);
    }
  };

  const refreshWorkspaceContext = useCallback(async (wsId: string) => {
    const [sesRes, mediaRes] = await Promise.all([
      daemonApi.listSessions(wsId),
      daemonApi.listWorkspaceMedia(wsId),
    ]);
    setSessionsByWs((prev) => ({ ...prev, [wsId]: sesRes.sessions }));
    setMediaItems(mediaRes.items);
    return sesRes.sessions;
  }, []);

  useEffect(() => {
    if (!selectedWsId) return;
    const ws = workspaces.find((w) => w.id === selectedWsId);
    if (ws) {
      setActiveEngine(ws.defaultEngine);
      setActiveProvider(ws.defaultModel.provider);
      setActiveModelId(ws.defaultModel.modelId);
    }
    void refreshWorkspaceContext(selectedWsId).then((list) => {
      setSelectedSessionId((prev) => {
        if (prev && list.some((s) => s.id === prev)) return prev;
        return list[0]?.id ?? null;
      });
    });
  }, [selectedWsId, workspaces, refreshWorkspaceContext]);

  useEffect(() => {
    if (!selectedSessionId) {
      setMessages([]);
      setRuntimeState(null);
      return;
    }
    void daemonApi.listMessages(selectedSessionId).then((res) => {
      setMessages(res.messages);
    });
  }, [selectedSessionId]);

  // 切换会话或运行时后，拉取该运行时真实的模型列表、effort 档位与上下文占用
  useEffect(() => {
    if (!selectedSessionId) {
      setRuntimeState(null);
      return;
    }
    let cancelled = false;
    setLoadingRuntimeState(true);
    void daemonApi
      .getSessionRuntimeState(selectedSessionId, activeEngine)
      .then((st) => {
        if (!cancelled) setRuntimeState(st);
      })
      .catch(() => {
        if (!cancelled) setRuntimeState(null);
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
    try {
      const updated = await daemonApi.updateSessionRuntimeState(selectedSessionId, {
        engineKind: targetEngine,
        ...patch,
      });
      setRuntimeState(updated);
    } catch (err) {
      setActionNotice(err instanceof Error ? err.message : "切换模型配置失败");
    }
  };

  const scrollTrigger = `${messages.length}:${streamingText.length}:${toolTraces.length}`;
  useEffect(() => {
    if (!scrollTrigger || activeView !== "chat") return;
    scrollEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [scrollTrigger, activeView]);

  useEffect(() => {
    const matched = providers.find((p) => p.provider === settingsProvider);
    if (matched) {
      setSettingsBaseUrl(matched.baseUrl);
      setSettingsModel(matched.defaultModel);
      setSettingsApiKey("");
    }
  }, [settingsProvider, providers]);

  const selectSession = (wsId: string, sessionId: string) => {
    setSelectedWsId(wsId);
    setSelectedSessionId(sessionId);
  };

  const handleCreateSession = async (wsId: string) => {
    const currentList = sessionsByWs[wsId] ?? [];
    const res = await daemonApi.createSession(wsId, `对话 ${currentList.length + 1}`, activeEngine);
    setSessionsByWs((prev) => ({ ...prev, [wsId]: [res.session, ...(prev[wsId] ?? [])] }));
    selectSession(wsId, res.session.id);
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
    activeRunId && (activeRunEngine === "pi" || activeRunEngine === "acp-codex"),
  );

  const startTurnImmediately = async (text: string) => {
    if (!selectedSessionId) return;
    const targetSessionId = selectedSessionId;
    setStreamingText("");
    setStreamingThinking("");
    setToolTraces([]);
    setActionNotice(null);

    try {
      const turnEngine = activeEngine;
      const { runId } = await daemonApi.startTurn(targetSessionId, {
        prompt: text,
        engineKind: turnEngine,
        model: { provider: activeProvider, modelId: activeModelId },
        executionTarget,
        wslDistro: executionTarget === "wsl" ? (wslDistro ?? undefined) : undefined,
      });
      setActiveRunId(runId);
      setActiveRunSessionId(targetSessionId);
      setActiveRunEngine(turnEngine);

      // 先建 SSE 订阅再刷新消息列表，消除短回合/秒失败时的事件竞态
      unsubRef.current?.();
      let settled = false;
      unsubRef.current = await daemonApi.subscribeRunEvents(
        runId,
        (ev: LumiRunEvent) => {
          if (ev.type === "text_delta") {
            setStreamingText((prev) => prev + ev.delta);
          } else if (ev.type === "thinking_delta") {
            setStreamingThinking((prev) => prev + ev.delta);
          } else if (ev.type === "tool_start") {
            setToolTraces((prev) => [
              ...prev,
              { id: ev.toolCallId, name: ev.toolName, status: "running" },
            ]);
          } else if (ev.type === "tool_end") {
            setToolTraces((prev) =>
              prev.map((t) =>
                t.id === ev.toolCallId
                  ? { ...t, status: ev.isError ? "error" : "ok", summary: ev.summary }
                  : t,
              ),
            );
          } else if (ev.type === "usage_update") {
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
          } else if (ev.type === "approval_created") {
            if (selectedWsId) {
              void refreshLocalApprovals(selectedWsId);
            }
            void window.lumiDesktop?.notify({
              title: "新的待签核卡片",
              body: ev.summary,
            });
          } else if (ev.type === "run_done") {
            settled = true;
            setActiveRunId(null);
            setActiveRunSessionId(null);
            setActiveRunEngine(null);
            setStreamingText("");
            setStreamingThinking("");
            setToolTraces([]);
            if (ev.error) setActionNotice(ev.error);
            void daemonApi.listMessages(targetSessionId).then((r) => setMessages(r.messages));
            if (selectedWsId) {
              void refreshWorkspaceContext(selectedWsId);
            }
            // 若有排队消息且不是被用户取消的，自动发下一条（对齐 Orca 队列行为）
            if (ev.status !== "cancelled" && queuedPromptsRef.current.length > 0) {
              const [nextItem, ...rest] = queuedPromptsRef.current;
              queuedPromptsRef.current = rest;
              setQueuedPrompts(rest);
              if (nextItem) {
                setTimeout(() => {
                  void startTurnImmediately(nextItem.text);
                }, 80);
              }
            }
          }
        },
        () => {
          if (settled) return;
          setActiveRunId(null);
          setActiveRunSessionId(null);
          setActiveRunEngine(null);
          setActionNotice("与本机后台服务的事件连接中断，已重新拉取最新消息");
          void daemonApi.listMessages(targetSessionId).then((r) => setMessages(r.messages));
        },
      );

      void daemonApi.listMessages(targetSessionId).then((r) => setMessages(r.messages));
    } catch (err) {
      setActiveRunId(null);
      setActiveRunSessionId(null);
      setActiveRunEngine(null);
      setActionNotice((err as Error).message);
    }
  };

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
    const accountMentions = mentionsToSend.filter((m) => m.kind === "account");
    const docMentions = mentionsToSend.filter((m) => m.kind === "doc");
    if (mediaMentions.length > 0) {
      mentionLines.push(`引用素材：${mediaMentions.map((m) => m.sublabel).join("、")}`);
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

    if (activeRunId) {
      if (!overrideText) {
        setInputText("");
        setAttachedMentions([]);
      }
      if (canSteerActiveRun) {
        try {
          await daemonApi.steerRun(activeRunId, text);
        } catch (err) {
          setActionNotice((err as Error).message);
        }
      } else {
        const next = [
          ...queuedPromptsRef.current,
          { id: `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`, text },
        ];
        queuedPromptsRef.current = next;
        setQueuedPrompts(next);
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
      setActionNotice("已保存设置");
      setShowSettingsModal(false);
    } catch (err) {
      setActionNotice((err as Error).message);
    }
  };

  const platform = window.lumiDesktop?.platform ?? health?.platform ?? "win32";
  const isWin = platform === "win32";
  const isMac = platform === "darwin";

  const activeSession = selectedSessionId ? (allSessionsMap.get(selectedSessionId) ?? null) : null;
  const skillPopupOpen = (slashQuery !== null || showSkillPalette) && filteredSkills.length > 0;

  const localFileUrl = (item: LocalMediaItem) => {
    if (!selectedWorkspace) return "";
    return `${daemonBase}/api/workspaces/${encodeURIComponent(selectedWorkspace.id)}/media/file?path=${encodeURIComponent(item.path)}`;
  };

  // 从助手回复中匹配提到的本地产物文件，按截图样式以 3 列卡片直接渲染在回答下方
  const matchMentionedMedia = (text: string): LocalMediaItem[] => {
    if (!text || mediaItems.length === 0) return [];
    const lower = text.toLowerCase();
    return mediaItems
      .filter(
        (m) =>
          (m.kind === "video" || m.kind === "image") &&
          (lower.includes(m.name.toLowerCase()) || lower.includes(m.relativePath.toLowerCase())),
      )
      .slice(0, 12);
  };

  return (
    <TooltipProvider delayDuration={300}>
      <div className="flex h-screen w-screen overflow-hidden bg-background text-foreground">
        {/* 左侧栏（1:1 还原 x-lumi-agent/apps/web/src/components/layout/sidebar.tsx） */}
        {leftOpen && (
          <WorkspaceSidebar
            isMac={isMac}
            activeView={activeView}
            onChangeView={setActiveView}
            onToggleSidebar={() => setLeftOpen(false)}
            cloudWorkspaces={cloudWorkspaces}
            selectedCloudWsId={selectedCloudWsId}
            cloudSignedIn={Boolean(lumiAccount?.signedIn)}
            cloudCanWrite={cloudRole !== "viewer"}
            quota={cloudQuota}
            theme={theme}
            onChangeTheme={setTheme}
            onSelectCloudWorkspace={handleSelectCloudWs}
            onNewCloudWorkspace={() => {
              setOnboardingTargetWsId(null);
              setActiveView("onboarding");
            }}
            onOpenWorkspaceOnboarding={() => {
              setOnboardingTargetWsId(selectedCloudWsId);
              setActiveView("onboarding");
            }}
            onOpenWorkspaceSettings={() => {
              setSettingsInitialTab("general");
              setActiveView("settings");
            }}
            activeWorkspaceId={selectedWsId}
            sessions={selectedWsId ? (sessionsByWs[selectedWsId] ?? []) : []}
            selectedSessionId={selectedSessionId}
            activeRunSessionId={activeRunSessionId}
            accountEmail={lumiAccount?.user?.email ?? null}
            onSelectSession={selectSession}
            onCreateSession={(wsId) => void handleCreateSession(wsId)}
            onOpenLogin={() => {
              setOnboardingStep(1);
              setShowOnboarding(true);
            }}
            onOpenRuntimeWizard={() => {
              setOnboardingStep(3);
              setShowOnboarding(true);
            }}
            onOpenLocalSettings={() => setShowSettingsModal(true)}
            onSignOut={() => {
              void daemonApi.signOutLumiAccount().then(() => refreshBootstrap());
            }}
            updateStatus={updateStatus}
            onCheckForUpdates={() => void handleCheckForUpdates()}
            onInstallUpdate={() => void handleInstallUpdate()}
            onOpenUpdateReleaseUrl={(url) => void window.lumiDesktop?.openExternal(url)}
          />
        )}

        {/* 右侧主画布（去掉黑条 Tab Bar，1:1 还原云端 Lumi 纯净单行顶栏 + 白底主区） */}
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden bg-background">
          {daemonError && (
            <div className="flex items-center justify-between border-b border-border bg-[var(--status-err-bg)] px-4 py-1.5 text-xs text-[var(--status-err-fg)]">
              <span>{daemonError}</span>
              <button
                type="button"
                onClick={() => void refreshBootstrap()}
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
                    jumpToChatWithPrompt(prompt);
                    return true;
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
                  onOpenConversation={(sessionId) => {
                    if (selectedWsId && sessionId) {
                      void selectSession(selectedWsId, sessionId);
                    }
                    setActiveView("chat");
                  }}
                  onConversationsChanged={() => {
                    if (selectedWsId) void refreshWorkspaceContext(selectedWsId);
                  }}
                  onOpenNotificationSettings={() => setShowSettingsModal(true)}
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
                    void daemonApi.signOutLumiAccount().then(() => refreshBootstrap());
                  }}
                  onToast={showToast}
                  onTenantSwitched={async () => {
                    const snap = await daemonApi.syncLumiAccount();
                    setLumiAccount(snap);
                    await refreshBootstrap();
                  }}
                />
              </main>
            ) : (
              /* 对话页（1:1 还原截图：纯白画布 + 顶部会话标题与产物开关 + 纯净消息流 + 底部白底圆角输入框） */
              <main className="relative flex min-w-0 flex-1 flex-col bg-card">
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
                    <button
                      type="button"
                      onClick={() => setRightOpen((v) => !v)}
                      title={rightOpen ? "收起产物面板" : "展开产物面板"}
                      className={`flex h-7 cursor-pointer items-center gap-1.5 rounded-lg border px-2 text-xs font-medium transition-colors ${
                        rightOpen
                          ? "border-border bg-muted text-foreground"
                          : "border-transparent text-muted-foreground hover:bg-accent hover:text-foreground"
                      }`}
                    >
                      <PanelRight className="size-3.5" />
                      <span className="font-mono tabular-nums">{mediaItems.length}</span>
                    </button>
                  </div>
                </header>

                {actionNotice && (
                  <div className="flex items-center justify-between border-b border-border bg-[var(--status-warn-bg)] px-5 py-1.5 text-xs text-[var(--status-warn-fg)]">
                    <span>{actionNotice}</span>
                    <button
                      type="button"
                      onClick={() => setActionNotice(null)}
                      className="cursor-pointer text-xs underline"
                    >
                      关闭
                    </button>
                  </div>
                )}

                <div className="flex-1 overflow-y-auto px-6 pt-6 pb-8">
                  <div className="mx-auto max-w-[820px] space-y-6">
                    {messages.length === 0 && !activeRunId && (
                      <div className="mt-14 space-y-6">
                        <h2 className="text-center text-2xl font-semibold tracking-tight text-foreground">
                          {activeCloudWorkspace
                            ? `${activeCloudWorkspace.name}，今天做什么？`
                            : "今天做什么？"}
                        </h2>

                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                          {[
                            {
                              title: "改写多平台社媒文案",
                              desc: "把核心卖点拆成 TikTok、Instagram、X 合规发布稿",
                              prompt:
                                "/platform_adapter 结合品牌知识库，把这份卖点改写成 TikTok、Instagram 和 X 的发布文案：",
                            },
                            {
                              title: "本地视频拆解与剪辑",
                              desc: "直接扫描本地文件夹原片并输出成片，不上传原片",
                              prompt:
                                "/reels_scripting 扫描本机素材目录里的视频，结合品牌知识库给出剪辑与口播方案",
                            },
                            {
                              title: "合规体检 + 本机签核",
                              desc: "检查画幅、违禁词并生成发布签核卡，签字再发",
                              prompt:
                                "/publishing 核对本地成片规格与违禁词，检查通过后生成待签核发布卡",
                            },
                            {
                              title: "评论与数据复盘",
                              desc: "结合账号表现给出下周高转化选题方向",
                              prompt: "结合品牌知识库和近期账号表现，输出下周 5 条高转化短视频选题",
                            },
                          ].map((card) => (
                            <button
                              key={card.title}
                              type="button"
                              onClick={() => setInputText(card.prompt)}
                              className="soft-card group flex cursor-pointer flex-col justify-between border border-border p-4 text-left transition-colors hover:border-foreground/25"
                            >
                              <span className="text-[13px] font-semibold text-foreground">
                                {card.title}
                              </span>
                              <span className="mt-1 text-xs text-muted-foreground">
                                {card.desc}
                              </span>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {messages.map((msg) => {
                      if (msg.role === "user") {
                        const userMedia = matchMentionedMedia(msg.contentText);
                        return (
                          <div key={msg.id} className="flex flex-col items-end gap-2">
                            {userMedia.length > 0 && (
                              <div className="flex max-w-[78%] flex-wrap justify-end gap-2">
                                {userMedia.map((item) => {
                                  const url = localFileUrl(item);
                                  return (
                                    <button
                                      key={item.path}
                                      type="button"
                                      onClick={() => setInlinePreviewItem(item)}
                                      className="group relative flex cursor-pointer items-center gap-2 overflow-hidden rounded-xl border border-border bg-card p-1.5 pr-2.5 text-left shadow-xs transition-colors hover:border-foreground/25"
                                    >
                                      {item.kind === "image" ? (
                                        <img
                                          src={url}
                                          alt={item.name}
                                          loading="lazy"
                                          className="size-11 shrink-0 rounded-lg object-cover"
                                        />
                                      ) : item.kind === "video" ? (
                                        <div className="relative size-11 shrink-0 overflow-hidden rounded-lg bg-foreground/90">
                                          <video
                                            src={`${url}#t=0.1`}
                                            muted
                                            playsInline
                                            preload="metadata"
                                            className="size-full object-cover"
                                          >
                                            <track kind="captions" />
                                          </video>
                                          <span className="absolute inset-0 flex items-center justify-center bg-black/25">
                                            <Play className="size-3.5 fill-white text-white" />
                                          </span>
                                        </div>
                                      ) : (
                                        <span className="grid size-11 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground">
                                          <FileText className="size-4" />
                                        </span>
                                      )}
                                      <div className="min-w-0 max-w-[160px]">
                                        <div className="truncate text-xs font-medium text-foreground">
                                          {item.name}
                                        </div>
                                        <div className="truncate font-mono text-[10px] text-muted-foreground">
                                          {item.relativePath}
                                        </div>
                                      </div>
                                    </button>
                                  );
                                })}
                              </div>
                            )}
                            <div className="max-w-[78%] rounded-2xl bg-muted px-4 py-2.5 text-[14px] leading-relaxed text-foreground">
                              <span className="whitespace-pre-wrap">{msg.contentText}</span>
                            </div>
                          </div>
                        );
                      }
                      const mentionedMedia = matchMentionedMedia(msg.contentText);
                      const persistedThinking =
                        typeof msg.meta?.thinking === "string" && msg.meta.thinking.trim()
                          ? msg.meta.thinking
                          : null;
                      const persistedTools = Array.isArray(msg.meta?.toolTraces)
                        ? msg.meta.toolTraces
                        : [];
                      return (
                        <div key={msg.id} className="space-y-2.5">
                          {persistedThinking && (
                            <details className="rounded-lg border border-border/70 bg-muted/35 px-3 py-2 text-xs text-muted-foreground">
                              <summary className="cursor-pointer select-none font-medium text-foreground/80">
                                思考过程
                              </summary>
                              <p className="mt-1.5 whitespace-pre-wrap leading-relaxed">
                                {persistedThinking}
                              </p>
                            </details>
                          )}
                          {persistedTools.length > 0 && (
                            <div className="flex flex-wrap gap-1.5">
                              {persistedTools.map((t) => (
                                <span
                                  key={t.id}
                                  className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] ${
                                    t.status === "error"
                                      ? "border-[var(--status-err-fg)]/30 bg-[var(--status-err-bg)] text-[var(--status-err-fg)]"
                                      : "border-border bg-muted/40 text-muted-foreground"
                                  }`}
                                >
                                  <span>{t.status === "error" ? "✕" : "✓"}</span>
                                  <span className="max-w-[260px] truncate">{t.name}</span>
                                </span>
                              ))}
                            </div>
                          )}
                          <RichText text={msg.contentText} />
                          {mentionedMedia.length > 0 && (
                            <div className="flex flex-wrap gap-2.5 pt-1">
                              {mentionedMedia.map((item) => {
                                const url = localFileUrl(item);
                                return (
                                  <div
                                    key={item.path}
                                    className="soft-card flex w-full items-center gap-2.5 overflow-hidden border border-border p-2 transition-colors hover:border-foreground/20 sm:w-[252px]"
                                  >
                                    <button
                                      type="button"
                                      onClick={() => setInlinePreviewItem(item)}
                                      className="group flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-left"
                                    >
                                      <div className="relative h-14 w-16 shrink-0 overflow-hidden rounded-lg bg-foreground/90">
                                        {item.kind === "image" ? (
                                          <img
                                            src={url}
                                            alt={item.name}
                                            loading="lazy"
                                            className="size-full object-cover"
                                          />
                                        ) : (
                                          <>
                                            <video
                                              src={`${url}#t=0.1`}
                                              muted
                                              playsInline
                                              preload="metadata"
                                              className="size-full object-cover"
                                            >
                                              <track kind="captions" />
                                            </video>
                                            <span className="absolute inset-0 flex items-center justify-center">
                                              <span className="grid size-6 place-items-center rounded-full bg-background/85 text-foreground shadow-xs">
                                                <Play className="ml-0.5 size-3 fill-current" />
                                              </span>
                                            </span>
                                          </>
                                        )}
                                      </div>
                                      <div className="min-w-0 flex-1">
                                        <div className="truncate text-xs font-medium text-foreground">
                                          {item.name}
                                        </div>
                                        <div className="mt-1 flex items-center gap-1 text-[11px] text-muted-foreground">
                                          {item.kind === "video" ? (
                                            <Film className="size-3 shrink-0 text-tide" />
                                          ) : (
                                            <ImageIcon className="size-3 shrink-0 text-harbor" />
                                          )}
                                          <span>点击预览</span>
                                        </div>
                                      </div>
                                    </button>
                                    <a
                                      href={url}
                                      download={item.name}
                                      title="另存为"
                                      className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground"
                                    >
                                      <Download className="size-4" />
                                    </a>
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      );
                    })}

                    {/* 运行态：1:1 还原截图「✓ 思考并完成了 N 个步骤 >」折叠样式 */}
                    {activeRunId && (
                      <div className="space-y-3">
                        <button
                          type="button"
                          onClick={() => setStepsExpanded((v) => !v)}
                          className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground"
                        >
                          <Check className="size-3.5 text-[var(--status-ok-fg)]" />
                          <span>
                            {toolTraces.length > 0
                              ? `思考并执行 ${toolTraces.length} 个步骤`
                              : "正在思考…"}
                          </span>
                          {stepsExpanded ? (
                            <ChevronDown className="size-3.5" />
                          ) : (
                            <ChevronRight className="size-3.5" />
                          )}
                        </button>

                        {stepsExpanded && (
                          <div className="space-y-2 rounded-xl border border-border/80 bg-muted/40 p-3 text-xs">
                            {streamingThinking && (
                              <pre className="max-h-40 overflow-auto whitespace-pre-wrap font-mono text-[11px] leading-relaxed text-muted-foreground">
                                {streamingThinking}
                              </pre>
                            )}
                            {toolTraces.map((t) => {
                              const expanded = Boolean(expandedTools[t.id]);
                              return (
                                <div key={t.id} className="rounded-lg border border-border bg-card">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setExpandedTools((prev) => ({
                                        ...prev,
                                        [t.id]: !prev[t.id],
                                      }))
                                    }
                                    className="flex w-full cursor-pointer items-center justify-between gap-2 px-3 py-1.5 text-left"
                                  >
                                    <span className="flex items-center gap-2 font-mono text-[11.5px]">
                                      <Terminal className="size-3.5 text-tide" />
                                      <span className="font-medium text-foreground">{t.name}</span>
                                    </span>
                                    <span className="text-[11px] text-muted-foreground">
                                      {t.status === "running" ? "执行中…" : "完成"}
                                    </span>
                                  </button>
                                  {expanded && t.summary && (
                                    <pre className="max-h-36 overflow-auto border-t border-border px-3 py-2 font-mono text-[11px] text-muted-foreground whitespace-pre-wrap">
                                      {t.summary}
                                    </pre>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        )}

                        {streamingText && <RichText text={streamingText} />}
                      </div>
                    )}

                    {/* 本机待签核发布卡（全部留在本地，只有签字发布这一步才上传并外发） */}
                    {localApprovals.filter((a) => a.status === "pending" || a.status === "failed")
                      .length > 0 && (
                      <div className="space-y-3 pt-2">
                        {localApprovals
                          .filter((a) => a.status === "pending" || a.status === "failed")
                          .map((card) => (
                            <div
                              key={card.id}
                              className="soft-card space-y-2.5 border border-border p-4"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-sm font-semibold text-foreground">
                                  {card.summary}
                                </span>
                                <span
                                  className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                                    card.status === "pending"
                                      ? "bg-[var(--status-warn-bg)] text-[var(--status-warn-fg)]"
                                      : "bg-[var(--status-err-bg)] text-[var(--status-err-fg)]"
                                  }`}
                                >
                                  {card.status === "pending" ? "待签核" : "发布失败"}
                                </span>
                              </div>
                              {card.frozenPayload.caption && (
                                <p className="whitespace-pre-wrap text-xs leading-relaxed text-muted-foreground">
                                  {card.frozenPayload.caption}
                                </p>
                              )}
                              {card.errorMessage && (
                                <div className="rounded-lg bg-[var(--status-err-bg)] px-3 py-2 text-xs text-[var(--status-err-fg)]">
                                  {card.errorMessage}
                                </div>
                              )}
                              <div className="flex items-center gap-2 pt-1">
                                {card.status === "pending" ? (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() => void handleLocalApprovalAction(card, "sign")}
                                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-beacon px-3.5 py-1.5 text-xs font-semibold text-white hover:opacity-90"
                                    >
                                      <CheckCircle2 className="size-3.5" />
                                      签字发布
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => void handleLocalApprovalAction(card, "reject")}
                                      className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-border px-3 py-1.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
                                    >
                                      <XCircle className="size-3.5" />
                                      拒绝
                                    </button>
                                  </>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => void handleLocalApprovalAction(card, "retry")}
                                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-beacon px-3.5 py-1.5 text-xs font-semibold text-white hover:opacity-90"
                                  >
                                    <RefreshCw className="size-3.5" />
                                    人工确认后重试
                                  </button>
                                )}
                              </div>
                            </div>
                          ))}
                      </div>
                    )}

                    <div ref={scrollEndRef} />
                  </div>
                </div>

                {/* 底部输入框（1:1 还原截图纯白圆角卡片 + 左下 @引用 /技能 + 右下运行时与发送） */}
                <div className="relative shrink-0 bg-card px-6 pt-2 pb-5">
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
                        {filteredSkills.map((sk) => (
                          <button
                            key={sk.name}
                            type="button"
                            onClick={() => {
                              setInputText(`/${sk.name} `);
                              setShowSkillPalette(false);
                            }}
                            className="flex w-full cursor-pointer items-start justify-between gap-3 px-3.5 py-2 text-left transition-colors hover:bg-muted"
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
                          <button
                            type="button"
                            onClick={() => {
                              const next = queuedPromptsRef.current.filter((q) => q.id !== item.id);
                              queuedPromptsRef.current = next;
                              setQueuedPrompts(next);
                            }}
                            className="shrink-0 cursor-pointer rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
                          >
                            <X className="size-3" />
                          </button>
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
                                      className="size-10 shrink-0 rounded-lg object-cover"
                                    />
                                  ) : att.mediaKind === "video" ? (
                                    <div className="relative size-10 shrink-0 overflow-hidden rounded-lg bg-foreground/90">
                                      <video
                                        src={`${url}#t=0.1`}
                                        muted
                                        playsInline
                                        preload="metadata"
                                        className="size-full object-cover"
                                      >
                                        <track kind="captions" />
                                      </video>
                                      <span className="absolute inset-0 flex items-center justify-center bg-black/25">
                                        <Play className="size-3 fill-white text-white" />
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
                              className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-muted/40 px-2.5 py-1 text-xs text-foreground"
                            >
                              {att.kind === "account" && att.platform ? (
                                <PlatformIcon platform={att.platform} className="size-3.5" />
                              ) : (
                                <FileText className="size-3.5 text-muted-foreground" />
                              )}
                              <span className="max-w-[160px] truncate">{att.label}</span>
                              <button
                                type="button"
                                aria-label={`移除 ${att.label}`}
                                onClick={() =>
                                  setAttachedMentions((prev) => prev.filter((x) => x.id !== att.id))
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
                          <button
                            type="button"
                            onClick={() => void handleChangeLocalDir()}
                            title={`更换本地素材文件夹（当前：${selectedWorkspace.rootDir}）`}
                            className="inline-flex cursor-pointer items-center gap-1 rounded-lg px-2 py-1 transition-colors hover:bg-muted hover:text-foreground"
                          >
                            <Plus className="size-3.5" />
                            <FolderOpen className="size-3.5" />
                          </button>
                        )}
                      </div>

                      <div className="flex items-center gap-1.5">
                        <RuntimeModelPopover
                          activeEngine={activeEngine}
                          activePiModelId={activeModelId}
                          health={health}
                          runtimeState={runtimeState}
                          loadingRuntimeState={loadingRuntimeState}
                          onSelectEngine={(eng) => setActiveEngine(eng)}
                          onSelectModel={(eng, model) =>
                            void handleUpdateRuntimeOption(eng, { model })
                          }
                          onSelectEffort={(effort) =>
                            void handleUpdateRuntimeOption(activeEngine, { effort })
                          }
                          onRefresh={() => void refreshBootstrap()}
                          fetchModelsForEngine={async (eng) => {
                            if (!selectedSessionId) return null;
                            return daemonApi
                              .getSessionRuntimeState(selectedSessionId, eng)
                              .catch(() => null);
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
                            onClick={() => void daemonApi.cancelRun(activeRunId)}
                            title="停止"
                            className="flex size-8 cursor-pointer items-center justify-center rounded-full bg-foreground text-background transition hover:opacity-85"
                          >
                            <Square className="size-3 fill-current" />
                          </button>
                        ) : activeRunId && inputText.trim() ? (
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => void daemonApi.cancelRun(activeRunId)}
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
              </main>
            )}

            {/* 右侧「产物」面板（1:1 还原截图） */}
            {rightOpen && !isNonChatPage && (
              <InspectorPane
                workspace={selectedWorkspace}
                mediaItems={mediaItems}
                onChangeLocalDir={() => void handleChangeLocalDir()}
                onRefreshMedia={() => {
                  if (selectedWsId) void refreshWorkspaceContext(selectedWsId);
                }}
                onPickMediaIntoPrompt={(item) => {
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
                  setAttachedMentions((prev) =>
                    prev.some((x) => x.id === opt.id) ? prev : [...prev, opt],
                  );
                  requestAnimationFrame(() => composerRef.current?.focus());
                }}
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
