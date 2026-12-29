import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  FileText,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { PlatformIcon } from "@/components/platform-icon";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import {
  type AdAccountItem,
  type AdPlatform,
  adsApi,
  api,
  type Caller,
  connectionsApi,
  type OnboardingAccountPersonaDraft,
  type OnboardingDocDraft,
  type OnboardingProgressStep,
  type OnboardingQaDraft,
  type OnboardingQuestionDraft,
  type OnboardingStateView,
  onboardingApi,
  type SocialConnection,
  type Workspace,
} from "@/lib/api";
import { uploadWorkspaceFile } from "@/lib/uploads";
import { cn } from "@/lib/utils";

const BLOCKED_AD_ACCOUNT_TIP = "该广告账户暂不支持自动化，无法关联到当前空间";

function isAdAccountBlocked(acct: AdAccountItem): boolean {
  return acct.platform === "meta" && acct.isAdsMcpEnabled === false;
}

function isSocialConnectionActive(conn: SocialConnection): boolean {
  return !conn.status || conn.status === "linked" || conn.status === "active";
}

const STEPS = ["品牌信息", "关联账号", "整理资料", "核对资料"];
const INLINE_SOCIAL_ACCOUNT_LIMIT = 8;
const DEFAULT_SOCIAL_PLATFORMS = [
  "instagram",
  "tiktok",
  "youtube",
  "facebook",
  "linkedin",
  "pinterest",
  "x",
];
const PLATFORM_LABELS: Record<string, string> = {
  instagram: "Instagram",
  tiktok: "TikTok",
  youtube: "YouTube",
  facebook: "Facebook",
  linkedin: "LinkedIn",
  pinterest: "Pinterest",
  threads: "Threads",
  x: "X",
  twitter: "X",
  reddit: "Reddit",
  meta: "Meta 广告账户",
};
const MAX_NAME_LEN = 40;
const MAX_FILES = 5;
const MAX_FILE_BYTES = 20 * 1024 * 1024;
const ACCEPTED_DOCS = ".pdf,.docx,.md,.markdown,.txt,.csv,.json";

interface PendingFile {
  localId: string;
  file?: File;
  assetId?: string;
  name: string;
  sizeBytes: number;
}

const FALLBACK_MANUAL_DOCS: OnboardingDocDraft[] = [
  { id: "positioning", title: "品牌定位", from: "手动填写", body: "" },
  { id: "voice", title: "品牌口径", from: "手动填写", body: "" },
  { id: "reply", title: "评论与私信口径", from: "手动填写", body: "" },
];

export interface OnboardingViewProps {
  identity: Caller;
  existingWorkspaces: Workspace[];
  /** 若传入已有工作区 ID,则继续该空间的引导;否则从新建空间开始 */
  initialWorkspaceId?: string | null;
  /** 可选:强制落到指定步骤(如从资产库点「重新整理品牌资料」直接进 Step 1) */
  initialStepOverride?: number | null;
  onWorkspaceCreated: (ws: Workspace) => void;
  onWorkspaceRenamed?: (workspaceId: string, name: string) => void;
  onCompleted?: (workspaceId: string) => void;
  onExit: () => void;
  onGoNewTask: () => void;
  onGoAssets: () => void;
  onGoAccounts: () => void;
  onToast: (msg: string) => void;
}

export function OnboardingView({
  identity,
  existingWorkspaces,
  initialWorkspaceId = null,
  initialStepOverride = null,
  onWorkspaceCreated,
  onWorkspaceRenamed,
  onCompleted,
  onExit,
  onGoNewTask,
  onGoAssets,
  onGoAccounts,
  onToast,
}: OnboardingViewProps) {
  const initialWs = initialWorkspaceId
    ? (existingWorkspaces.find((w) => w.id === initialWorkspaceId) ?? null)
    : null;

  const [workspaceId, setWorkspaceId] = useState<string | null>(
    initialWorkspaceId ?? initialWs?.id ?? null,
  );
  const [spaceName, setSpaceName] = useState(
    initialWs?.name ?? `新品牌空间 ${existingWorkspaces.length + 1}`,
  );
  const [siteUrl, setSiteUrl] = useState("");
  const [files, setFiles] = useState<PendingFile[]>([]);
  const [step, setStep] = useState(0); // 0..3, 4 = done
  const [loadingInitial, setLoadingInitial] = useState(Boolean(initialWs?.id));

  const [fieldErrors, setFieldErrors] = useState<{
    spaceName?: string;
    siteUrl?: string;
    files?: string;
  }>({});
  const [submitError, setSubmitError] = useState<{
    message: string;
    canSkipWebsite?: boolean;
  } | null>(null);
  const [submittingStep1, setSubmittingStep1] = useState(false);

  // Step 2: 真实社媒账号与广告账户(支持原地 OAuth 直连)
  const [loadingAccounts, setLoadingAccounts] = useState(false);
  const [socialPlatforms, setSocialPlatforms] = useState<string[]>(DEFAULT_SOCIAL_PLATFORMS);
  const [socialPool, setSocialPool] = useState<SocialConnection[]>([]);
  const [boundSocialIds, setBoundSocialIds] = useState<Set<string>>(new Set());
  const [adPool, setAdPool] = useState<AdAccountItem[]>([]);
  const [boundAdKeys, setBoundAdKeys] = useState<Set<string>>(new Set());
  const [savingAccounts, setSavingAccounts] = useState(false);
  const [linkingKey, setLinkingKey] = useState<string | null>(null);
  const [expandedSocialPlatforms, setExpandedSocialPlatforms] = useState<Set<string>>(new Set());
  const [socialSearchByPlatform, setSocialSearchByPlatform] = useState<Record<string, string>>({});
  const linkingCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      linkingCleanupRef.current?.();
    };
  }, []);

  // Step 3 & 4: 异步整理进度、草稿与确认
  const [progress, setProgress] = useState<OnboardingProgressStep[]>([]);
  const [analyzeError, setAnalyzeError] = useState<string | null>(null);
  const [pollSeq, setPollSeq] = useState(0);
  const [docs, setDocs] = useState<OnboardingDocDraft[]>([]);
  const [qa, setQa] = useState<OnboardingQaDraft[]>([]);
  const [questions, setQuestions] = useState<OnboardingQuestionDraft[]>([]);
  const [accountPersonas, setAccountPersonas] = useState<OnboardingAccountPersonaDraft[]>([]);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [editingDocId, setEditingDocId] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  // 记录本组件实例刚刚新建的 workspaceId,避免 onWorkspaceCreated 触发父组件更新 initialWorkspaceId 时并发回退状态
  const createdBySelfRef = useRef<string | null>(null);
  // 保留后端已关联的补充资料 ID,防止刷新/回到 Step 1 重新提交时静默覆盖清空
  const persistedAssetIdsRef = useRef<string[]>([]);

  const hydrateFromState = useCallback((state: OnboardingStateView) => {
    setSiteUrl(state.siteUrl);
    persistedAssetIdsRef.current = state.sourceAssetIds;
    setProgress(state.progress);
    setAnalyzeError(state.error);
    if (state.draft) {
      setDocs(state.draft.docs.length > 0 ? state.draft.docs : FALLBACK_MANUAL_DOCS);
      setQa(state.draft.qa);
      setQuestions(state.draft.questions);
      setAccountPersonas(state.draft.accounts ?? []);
    }
    if (state.answers) setAnswers(state.answers);
  }, []);

  // 加载 Step 2 账号池与可授权平台(支持按 scope 局部静默刷新,避免无关模块闪烁)
  const loadAccountPools = useCallback(
    async (targetWsId: string, opts?: { silent?: boolean; scope?: "all" | "social" | "ads" }) => {
      const scope = opts?.scope ?? "all";
      if (!opts?.silent) setLoadingAccounts(true);
      try {
        const [socialRes, adRes, platRes] = await Promise.allSettled([
          scope === "all" || scope === "social"
            ? connectionsApi.listForWorkspace(identity, targetWsId)
            : Promise.resolve(null),
          scope === "all" || scope === "ads"
            ? adsApi.listForWorkspace(identity, targetWsId)
            : Promise.resolve(null),
          scope === "all" ? connectionsApi.platforms(identity) : Promise.resolve(null),
        ]);
        if (socialRes.status === "fulfilled" && socialRes.value) {
          setSocialPool(socialRes.value.pool);
          setBoundSocialIds(new Set(socialRes.value.connections.map((c) => c.connectionId)));
        }
        if (adRes.status === "fulfilled" && adRes.value) {
          setAdPool(adRes.value.pool);
          setBoundAdKeys(new Set(adRes.value.accounts.map((a) => `${a.platform}:${a.id}`)));
        }
        if (platRes.status === "fulfilled" && platRes.value && platRes.value.length > 0) {
          setSocialPlatforms(platRes.value);
        }
      } finally {
        if (!opts?.silent) setLoadingAccounts(false);
      }
    },
    [identity],
  );

  // 通过 ref 读 initialWs.name,避免 Step 1 改名提交触发 onWorkspaceRenamed 时重跑整套初始化 effect
  const initialWsNameRef = useRef<string | undefined>(initialWs?.name);
  initialWsNameRef.current = initialWs?.name;

  // 如果打开的是已有工作区,精准恢复上次断点步骤与右侧账号进度(不闪屏;跳过本组件内刚刚新建的空间防竞态)
  useEffect(() => {
    if (!initialWs?.id || initialWs.id === createdBySelfRef.current) {
      setLoadingInitial(false);
      return;
    }
    let cancelled = false;
    setWorkspaceId(initialWs.id);
    if (initialWsNameRef.current) {
      setSpaceName(initialWsNameRef.current);
    }
    setLoadingInitial(true);
    void loadAccountPools(initialWs.id);
    onboardingApi
      .get(identity, initialWs.id)
      .then((state) => {
        if (cancelled) return;
        hydrateFromState(state);
        if (typeof initialStepOverride === "number") {
          setStep(initialStepOverride);
        } else if (state.status === "completed") {
          setStep(4);
        } else if (state.status === "review") {
          setStep(3);
        } else if (state.status === "processing" || state.status === "failed") {
          setStep(2);
        } else {
          setStep(Math.min(Math.max(state.currentStep - 1, 0), 3));
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoadingInitial(false);
      });
    return () => {
      cancelled = true;
    };
  }, [identity, initialWs?.id, initialStepOverride, hydrateFromState, loadAccountPools]);

  /** 原地弹出 OAuth 授权窗口并轮询结果,授权完成后自动绑定到当前品牌空间(不跳离引导页)。 */
  const startDirectLink = async (kind: "social" | "ads", platform: string) => {
    if (!workspaceId || linkingKey) return;
    const key = `${kind}:${platform}`;
    const isDesktop = Boolean(window.lumiDesktop);
    const popup = isDesktop
      ? null
      : window.open(
          "about:blank",
          kind === "ads" ? "lumi_onboarding_ads_link" : "lumi_onboarding_social_link",
          "width=560,height=720,left=200,top=100,resizable=yes,scrollbars=yes",
        );
    if (!isDesktop && !popup) {
      onToast("浏览器拦截了授权弹窗，请允许本站弹窗后再试");
      return;
    }

    setLinkingKey(key);
    let settled = false;
    let pollTimer: ReturnType<typeof setInterval> | null = null;
    let inFlight = false;
    let closedTicks = 0;

    const cleanup = () => {
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
      window.removeEventListener("message", onMessage);
      linkingCleanupRef.current = null;
    };

    const finish = async (ok: boolean, errorMsg: string | null, newIds: string[] = []) => {
      if (settled) return;
      settled = true;
      cleanup();
      try {
        if (popup && !popup.closed) popup.close();
      } catch {
        /* 忽略跨域关窗异常 */
      }
      setLinkingKey(null);
      if (ok) {
        // 单账号直接帮用户勾选;一次返回多个主页(如 Facebook)则由用户按需勾选,避免强行全选
        if (kind === "social" && newIds.length === 1) {
          await connectionsApi.bindToWorkspace(identity, workspaceId, newIds).catch(() => {});
        }
        await loadAccountPools(workspaceId, { silent: true, scope: kind });
        onToast(`${PLATFORM_LABELS[platform] ?? platform} 授权成功，已更新列表`);
      } else if (errorMsg) {
        onToast(errorMsg);
      }
    };

    const onMessage = (ev: MessageEvent) => {
      if (ev.origin !== window.location.origin) return;
      if (!ev.data || typeof ev.data !== "object") return;
      const d = ev.data as {
        type?: string;
        status?: string;
        connectionIds?: string[];
        error?: string;
      };
      if (d.type === "lumi_link_done" || d.type === "lumipath_link_complete") {
        if (d.status === "completed") {
          void finish(true, null, Array.isArray(d.connectionIds) ? d.connectionIds : []);
        } else if (d.status === "failed" || d.status === "expired") {
          void finish(false, d.error ?? "授权未完成，请重试");
        }
      }
    };

    window.addEventListener("message", onMessage);
    linkingCleanupRef.current = () => {
      settled = true;
      cleanup();
    };

    try {
      const started =
        kind === "ads"
          ? await adsApi.startLink(identity, platform as AdPlatform)
          : await connectionsApi.startLink(identity, platform);
      if (settled) return;
      if (isDesktop && window.lumiDesktop) {
        await window.lumiDesktop.openExternal(started.url);
      } else if (popup) {
        popup.location.href = started.url;
      }

      pollTimer = setInterval(async () => {
        if (settled || inFlight) return;
        if (popup?.closed) {
          closedTicks++;
          if (closedTicks >= 2) {
            await finish(false, null);
            await loadAccountPools(workspaceId, { silent: true, scope: kind });
            return;
          }
        }
        inFlight = true;
        try {
          const st =
            kind === "ads"
              ? await adsApi.linkStatus(identity, started.linkId)
              : await connectionsApi.linkStatus(identity, started.linkId);
          if (settled) return;
          if (st.status === "completed") {
            await finish(true, null, st.connectionIds ?? []);
          } else if (st.status === "failed") {
            await finish(false, st.error ?? "授权失败或已过期，请重试");
          }
        } catch {
          /* 轮询偶发波动忽略,等待下次 */
        } finally {
          inFlight = false;
        }
      }, 1500);
    } catch (err) {
      await finish(false, err instanceof Error ? err.message : "发起授权失败，请稍后重试");
    }
  };

  useEffect(() => {
    if (step === 1 && workspaceId) {
      void loadAccountPools(workspaceId);
    }
  }, [step, workspaceId, loadAccountPools]);

  // Step 3 轮询真实整理进度(pollSeq 递增时强制重启轮询,确保「重试整理」立即生效)
  useEffect(() => {
    void pollSeq;
    if (step !== 2 || !workspaceId) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let consecutiveErrors = 0;

    const poll = async () => {
      try {
        const state = await onboardingApi.get(identity, workspaceId);
        if (cancelled) return;
        consecutiveErrors = 0;
        hydrateFromState(state);
        if (state.status === "review") {
          setStep(3);
          return;
        }
        if (state.status === "failed") {
          setAnalyzeError(state.error ?? "整理失败，请重试");
          return;
        }
        if (state.status === "completed") {
          setStep(4);
          return;
        }
        timer = setTimeout(poll, 1500);
      } catch (err) {
        if (cancelled) return;
        consecutiveErrors++;
        if (consecutiveErrors < 3) {
          timer = setTimeout(poll, 2000);
          return;
        }
        setAnalyzeError(err instanceof Error ? err.message : "读取整理进度失败");
      }
    };

    timer = setTimeout(poll, 900);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [step, workspaceId, identity, hydrateFromState, pollSeq]);

  const handlePickFiles = (e: React.ChangeEvent<HTMLInputElement>) => {
    const picked = Array.from(e.target.files ?? []);
    e.target.value = "";
    if (picked.length === 0) return;

    const next = [...files];
    for (const raw of picked) {
      if (next.length >= MAX_FILES) {
        setFieldErrors((prev) => ({ ...prev, files: `最多上传 ${MAX_FILES} 份资料` }));
        return;
      }
      if (raw.size > MAX_FILE_BYTES) {
        setFieldErrors((prev) => ({
          ...prev,
          files: `「${raw.name}」超过 20MB 上限`,
        }));
        return;
      }
      next.push({
        localId: `${raw.name}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        file: raw,
        name: raw.name,
        sizeBytes: raw.size,
      });
    }
    setFieldErrors((prev) => ({ ...prev, files: undefined }));
    setFiles(next);
  };

  const submitStep1 = async (overrideSiteUrl?: string) => {
    const trimmedName = spaceName.trim();
    const trimmedUrl = (overrideSiteUrl ?? siteUrl).trim();
    const errs: { spaceName?: string; siteUrl?: string } = {};

    if (!trimmedName) errs.spaceName = "请填写空间 / 品牌名称";
    else if (trimmedName.length > MAX_NAME_LEN) errs.spaceName = `名称最多 ${MAX_NAME_LEN} 个字`;
    else if (
      existingWorkspaces.some(
        (w) => w.id !== workspaceId && w.name.trim().toLowerCase() === trimmedName.toLowerCase(),
      )
    ) {
      errs.spaceName = "已有同名品牌空间，换个名字吧";
    }

    if (trimmedUrl) {
      try {
        const parsed = new URL(trimmedUrl);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
          errs.siteUrl = "请填写以 http:// 或 https:// 开头的完整网址";
        }
      } catch {
        errs.siteUrl = "官网地址格式不对，例如 https://aivisual.studio";
      }
    }

    if (errs.spaceName || errs.siteUrl) {
      setFieldErrors(errs);
      return;
    }

    setFieldErrors({});
    setSubmitError(null);
    setSubmittingStep1(true);

    try {
      let targetWsId = workspaceId;
      if (!targetWsId) {
        const created = await api<Workspace>(identity, "/workspaces", { name: trimmedName });
        targetWsId = created.id;
        createdBySelfRef.current = created.id;
        setWorkspaceId(created.id);
        onWorkspaceCreated(created);
      }

      // 逐个上传未落库的补充资料到 OSS 并登记资产(保留后端已有 sourceAssetIds 不静默覆盖)
      const uploadedIds: string[] = [...persistedAssetIdsRef.current];
      const updatedFiles: PendingFile[] = [];
      for (const item of files) {
        if (item.assetId) {
          if (!uploadedIds.includes(item.assetId)) uploadedIds.push(item.assetId);
          updatedFiles.push(item);
        } else if (item.file) {
          const asset = await uploadWorkspaceFile({
            caller: identity,
            workspaceId: targetWsId,
            file: item.file,
          });
          if (!uploadedIds.includes(asset.id)) uploadedIds.push(asset.id);
          updatedFiles.push({ ...item, assetId: asset.id, file: undefined });
        }
      }
      setFiles(updatedFiles);
      persistedAssetIdsRef.current = uploadedIds;

      await onboardingApi.saveBrand(identity, targetWsId, {
        name: trimmedName,
        siteUrl: trimmedUrl,
        sourceAssetIds: uploadedIds,
      });
      onWorkspaceRenamed?.(targetWsId, trimmedName);

      if (overrideSiteUrl !== undefined) setSiteUrl(trimmedUrl);
      setStep(1);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "保存品牌信息失败";
      setSubmitError({
        message: msg,
        canSkipWebsite: Boolean(trimmedUrl),
      });
    } finally {
      setSubmittingStep1(false);
    }
  };

  const toggleSocial = async (acct: SocialConnection) => {
    if (!workspaceId || savingAccounts) return;
    const prev = boundSocialIds;
    const next = new Set(prev);
    if (next.has(acct.connectionId)) next.delete(acct.connectionId);
    else next.add(acct.connectionId);
    setBoundSocialIds(next);
    setSavingAccounts(true);
    try {
      const platform = acct.platform.toLowerCase();
      const platformIds = socialPool
        .filter((c) => c.platform.toLowerCase() === platform && next.has(c.connectionId))
        .map((c) => c.connectionId);
      await connectionsApi.syncPlatformInWorkspace(identity, workspaceId, platform, platformIds);
    } catch (err) {
      setBoundSocialIds(prev);
      onToast(err instanceof Error ? err.message : "保存社媒绑定失败");
      void loadAccountPools(workspaceId, { silent: true, scope: "social" });
    } finally {
      setSavingAccounts(false);
    }
  };

  const toggleAdAccount = async (acct: AdAccountItem) => {
    if (!workspaceId || savingAccounts || isAdAccountBlocked(acct)) return;
    const prev = boundAdKeys;
    const key = `${acct.platform}:${acct.id}`;
    const next = new Set(prev);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    setBoundAdKeys(next);
    setSavingAccounts(true);
    try {
      const platform: AdPlatform = acct.platform;
      const adAccountIds = adPool
        .filter(
          (a) =>
            a.platform === platform && !isAdAccountBlocked(a) && next.has(`${a.platform}:${a.id}`),
        )
        .map((a) => a.id);
      await adsApi.syncPlatformInWorkspace(identity, workspaceId, platform, adAccountIds);
    } catch (err) {
      setBoundAdKeys(prev);
      onToast(err instanceof Error ? err.message : "保存广告账户绑定失败");
      void loadAccountPools(workspaceId, { silent: true, scope: "ads" });
    } finally {
      setSavingAccounts(false);
    }
  };

  const startAnalyze = async () => {
    if (!workspaceId) return;
    setAnalyzeError(null);
    setStep(2);
    try {
      const state = await onboardingApi.analyze(identity, workspaceId);
      hydrateFromState(state);
      setPollSeq((n) => n + 1);
    } catch (err) {
      setAnalyzeError(err instanceof Error ? err.message : "启动资料整理失败");
    }
  };

  const handleConfirm = async () => {
    if (!workspaceId) return;
    setConfirming(true);
    try {
      const state = await onboardingApi.confirm(identity, workspaceId, {
        docs,
        qa,
        answers,
        accounts: accountPersonas,
      });
      hydrateFromState(state);
      setStep(4);
      onCompleted?.(workspaceId);
      onToast("品牌资料已保存并同步到工作区");
    } catch (err) {
      onToast(err instanceof Error ? err.message : "保存资料失败");
    } finally {
      setConfirming(false);
    }
  };

  const handleExit = async () => {
    if (workspaceId && step < 4) {
      await onboardingApi.skip(identity, workspaceId).catch(() => {});
    }
    onExit();
  };

  const nameLen = spaceName.trim().length;

  return (
    <div className="h-full overflow-y-auto px-7 py-6 [scrollbar-gutter:stable]">
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-5">
        {/* 顶部 4 步进度条 */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <ol className="flex flex-wrap items-center gap-2">
            {STEPS.map((label, i) => {
              const done = i < step;
              const current = i === step;
              return (
                <li
                  key={label}
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium transition-colors",
                    current
                      ? "bg-primary text-primary-foreground"
                      : done
                        ? "bg-[var(--status-ok-bg)] text-[var(--status-ok-fg)]"
                        : "bg-muted text-muted-foreground",
                  )}
                >
                  <span className="font-mono text-[11px]">{done ? "✓" : i + 1}</span>
                  <span>{label}</span>
                </li>
              );
            })}
          </ol>

          <Button size="xs" variant="ghost" onClick={handleExit}>
            退出引导
          </Button>
        </div>

        {/* 主体单栏卡片（对齐原型 OnboardingView） */}
        <div className="space-y-5 rounded-xl border border-border/80 bg-card p-6">
          {loadingInitial && (
            <div className="flex items-center justify-center gap-2 py-16 text-xs text-muted-foreground">
              <Loader2 className="size-4 animate-spin" /> 正在恢复引导进度…
            </div>
          )}
          {/* STEP 1: 品牌信息 */}
          {!loadingInitial && step === 0 && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void submitStep1();
              }}
              noValidate
              className="space-y-5"
            >
              <div className="space-y-1">
                <h2 className="text-lg font-semibold text-foreground">新建品牌空间</h2>
                <p className="text-xs text-muted-foreground">
                  填一下品牌名称和官网，Lumi 会自动读取产品介绍和语气，省去手动写提示词
                </p>
              </div>

              {submitError && (
                <div
                  role="alert"
                  className="flex items-start gap-2.5 rounded-xl border border-destructive/30 bg-destructive/10 px-3.5 py-3 text-xs text-destructive"
                >
                  <AlertCircle className="mt-0.5 size-4 shrink-0" />
                  <div className="min-w-0 flex-1 space-y-2">
                    <div className="font-medium">{submitError.message}</div>
                    <div className="flex flex-wrap gap-2">
                      {submitError.canSkipWebsite && (
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          disabled={submittingStep1}
                          onClick={() => void submitStep1("")}
                        >
                          先跳过官网，直接下一步
                        </Button>
                      )}
                      <Button type="submit" size="xs" variant="outline" disabled={submittingStep1}>
                        <RefreshCw className="size-3" /> 重试
                      </Button>
                    </div>
                  </div>
                </div>
              )}

              <div className="max-w-xl space-y-4">
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label
                      htmlFor="onboarding-space-name"
                      className="text-xs font-medium text-foreground"
                    >
                      空间 / 品牌名称 <span className="text-destructive">*</span>
                    </label>
                    <span
                      className={cn(
                        "font-mono text-[11px]",
                        nameLen > MAX_NAME_LEN
                          ? "font-medium text-destructive"
                          : "text-muted-foreground",
                      )}
                    >
                      {nameLen}/{MAX_NAME_LEN}
                    </span>
                  </div>
                  <Input
                    id="onboarding-space-name"
                    value={spaceName}
                    disabled={submittingStep1}
                    onChange={(e) => {
                      setSpaceName(e.target.value);
                      setFieldErrors((p) => ({ ...p, spaceName: undefined }));
                    }}
                    placeholder="例如：刺猬星球 / AI Visual"
                  />
                  {fieldErrors.spaceName && (
                    <p className="text-xs text-destructive">{fieldErrors.spaceName}</p>
                  )}
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="onboarding-site-url"
                    className="text-xs font-medium text-foreground"
                  >
                    品牌官网（选填）
                  </label>
                  <Input
                    id="onboarding-site-url"
                    type="url"
                    value={siteUrl}
                    disabled={submittingStep1}
                    onChange={(e) => {
                      setSiteUrl(e.target.value);
                      setFieldErrors((p) => ({ ...p, siteUrl: undefined }));
                    }}
                    placeholder="https://aivisual.studio"
                  />
                  {fieldErrors.siteUrl ? (
                    <p className="text-xs text-destructive">{fieldErrors.siteUrl}</p>
                  ) : (
                    <p className="text-[11px] text-muted-foreground">
                      仅读取公开页面内容，不会修改或存储登录态
                    </p>
                  )}
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium text-foreground">补充资料（选填）</span>
                    <span className="text-[11px] text-muted-foreground">
                      最多 {MAX_FILES} 份，单份 ≤ 20MB
                    </span>
                  </div>

                  <input
                    ref={fileInputRef}
                    type="file"
                    multiple
                    accept={ACCEPTED_DOCS}
                    className="hidden"
                    onChange={handlePickFiles}
                  />

                  <div className="flex flex-wrap items-center gap-2">
                    {files.map((f) => (
                      <Badge key={f.localId} variant="secondary" className="gap-1.5 pr-1">
                        <FileText className="size-3 shrink-0" />
                        <span className="max-w-[200px] truncate">{f.name}</span>
                        <button
                          type="button"
                          disabled={submittingStep1}
                          aria-label={`移除 ${f.name}`}
                          onClick={() =>
                            setFiles((prev) => prev.filter((x) => x.localId !== f.localId))
                          }
                          className="cursor-pointer rounded-full p-0.5 hover:bg-muted"
                        >
                          <X className="size-3" />
                        </button>
                      </Badge>
                    ))}

                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      disabled={submittingStep1 || files.length >= MAX_FILES}
                      onClick={() => fileInputRef.current?.click()}
                    >
                      <Upload className="size-3" /> 上传 PDF / 文档
                    </Button>
                  </div>
                  {fieldErrors.files && (
                    <p className="text-xs text-destructive">{fieldErrors.files}</p>
                  )}
                </div>
              </div>

              <div className="flex justify-end border-t border-border/60 pt-4">
                <Button type="submit" disabled={submittingStep1}>
                  {submittingStep1 ? (
                    <>
                      <Loader2 className="size-4 animate-spin" /> 正在创建并上传…
                    </>
                  ) : (
                    <>
                      下一步：关联账号 <ArrowRight className="size-4" />
                    </>
                  )}
                </Button>
              </div>
            </form>
          )}

          {/* STEP 2: 关联账号（严格按原型 2 列平台大卡片布局，支持原地 OAuth 授权与按账号开关） */}
          {!loadingInitial && step === 1 && (
            <>
              <div className="space-y-1">
                <h2 className="text-lg font-semibold text-foreground">关联你的账号</h2>
                <p className="text-xs text-muted-foreground">
                  点选要接入的平台，Lumi 会用于发布内容与同步数据
                </p>
              </div>

              {loadingAccounts ? (
                <div className="flex items-center gap-2 py-8 text-xs text-muted-foreground">
                  <Loader2 className="size-4 animate-spin" /> 正在读取已授权账号…
                </div>
              ) : (
                <div className="space-y-5">
                  {/* 海外社媒账号 */}
                  <div className="space-y-2">
                    <div>
                      <div className="text-sm font-semibold text-foreground">海外社媒账号</div>
                      <div className="text-xs text-muted-foreground">
                        用于发布内容、回复评论与同步数据
                      </div>
                    </div>
                    <div className="grid gap-2.5 sm:grid-cols-2">
                      {socialPlatforms.map((plat) => {
                        const pKey = plat.toLowerCase();
                        const k = `social:${plat}`;
                        const busy = linkingKey === k;
                        const poolForPlat = socialPool
                          .filter((c) => c.platform.toLowerCase() === pKey)
                          .sort((a, b) => {
                            const aInactive = isSocialConnectionActive(a) ? 0 : 1;
                            const bInactive = isSocialConnectionActive(b) ? 0 : 1;
                            return aInactive - bInactive;
                          });
                        const boundForPlat = poolForPlat.filter((c) =>
                          boundSocialIds.has(c.connectionId),
                        );
                        const on = boundForPlat.length > 0;
                        const collapsible = poolForPlat.length > INLINE_SOCIAL_ACCOUNT_LIMIT;
                        const headerClickable = poolForPlat.length <= 1 || collapsible;
                        const expanded = expandedSocialPlatforms.has(pKey);
                        const query = socialSearchByPlatform[pKey] ?? "";
                        const trimmedQuery = query.trim().toLowerCase();
                        const bareQuery = trimmedQuery.replace(/^@/, "");
                        const visibleAccounts =
                          collapsible && !expanded
                            ? boundForPlat
                            : trimmedQuery
                              ? poolForPlat.filter((c) => {
                                  const name = (c.displayName ?? "").toLowerCase();
                                  const user = (c.username ?? "").toLowerCase().replace(/^@/, "");
                                  const id = c.connectionId.toLowerCase();
                                  return (
                                    name.includes(trimmedQuery) ||
                                    user.includes(bareQuery) ||
                                    `@${user}`.includes(trimmedQuery) ||
                                    id.includes(trimmedQuery)
                                  );
                                })
                              : poolForPlat;
                        const summary =
                          boundForPlat.length > 3
                            ? `已关联 ${boundForPlat.length} 个账号`
                            : boundForPlat.length > 0
                              ? boundForPlat
                                  .map(
                                    (c) =>
                                      c.displayName ||
                                      (c.username ? `@${c.username}` : c.connectionId),
                                  )
                                  .join(" · ")
                              : poolForPlat.length > 1
                                ? `已有 ${poolForPlat.length} 个已授权账号，在下方点选`
                                : poolForPlat.length === 1
                                  ? "已有 1 个已授权账号，点击关联"
                                  : "点击授权并关联账号";

                        const toggleExpanded = () => {
                          setExpandedSocialPlatforms((prev) => {
                            const next = new Set(prev);
                            if (next.has(pKey)) next.delete(pKey);
                            else next.add(pKey);
                            return next;
                          });
                        };

                        const handleCardClick = async () => {
                          if (!headerClickable || busy || savingAccounts || linkingKey) return;
                          if (poolForPlat.length === 0) {
                            void startDirectLink("social", plat);
                            return;
                          }
                          if (collapsible) {
                            toggleExpanded();
                            return;
                          }
                          if (!workspaceId) return;
                          const only = poolForPlat[0];
                          if (!only) return;
                          await toggleSocial(only);
                        };

                        const headerContent = (
                          <>
                            <div className="flex min-w-0 items-center gap-2.5">
                              <PlatformIcon platform={plat} className="size-5 shrink-0" />
                              <div className="min-w-0">
                                <div className="text-sm font-medium text-foreground">
                                  {PLATFORM_LABELS[pKey] ?? plat}
                                </div>
                                <div className="mt-0.5 truncate text-[11px] text-muted-foreground">
                                  {summary}
                                </div>
                              </div>
                            </div>
                            <Badge variant={on ? "ok" : "outline"} className="shrink-0">
                              {busy ? (
                                <span className="inline-flex items-center gap-1">
                                  <Loader2 className="size-3 animate-spin" /> 授权中
                                </span>
                              ) : on ? (
                                `已关联 ${boundForPlat.length}`
                              ) : collapsible ? (
                                <span className="inline-flex items-center gap-0.5">
                                  {expanded ? "收起" : `选择 (${poolForPlat.length})`}
                                  {expanded ? (
                                    <ChevronUp className="size-3" />
                                  ) : (
                                    <ChevronDown className="size-3" />
                                  )}
                                </span>
                              ) : poolForPlat.length > 1 ? (
                                "待选择"
                              ) : (
                                "关联"
                              )}
                            </Badge>
                          </>
                        );

                        return (
                          <div
                            key={plat}
                            className={cn(
                              "rounded-xl border transition-colors",
                              on
                                ? "border-primary bg-primary/5"
                                : headerClickable
                                  ? "border-border hover:bg-muted/40"
                                  : "border-border",
                            )}
                          >
                            {headerClickable ? (
                              <button
                                type="button"
                                disabled={Boolean(linkingKey) || savingAccounts}
                                onClick={() => void handleCardClick()}
                                className="flex w-full cursor-pointer items-start justify-between gap-2 p-3 text-left"
                              >
                                {headerContent}
                              </button>
                            ) : (
                              <div className="flex w-full items-start justify-between gap-2 p-3 text-left">
                                {headerContent}
                              </div>
                            )}

                            {poolForPlat.length > 0 && (
                              <div className="space-y-2 border-t border-border/50 px-3 py-2">
                                {collapsible && expanded && (
                                  <div className="relative">
                                    <Search className="pointer-events-none absolute top-1/2 left-2 size-3 -translate-y-1/2 text-muted-foreground" />
                                    <Input
                                      value={query}
                                      onChange={(e) =>
                                        setSocialSearchByPlatform((prev) => ({
                                          ...prev,
                                          [pKey]: e.target.value,
                                        }))
                                      }
                                      aria-label={`搜索 ${PLATFORM_LABELS[pKey] ?? plat} 账号`}
                                      placeholder={`搜索 ${PLATFORM_LABELS[pKey] ?? plat} 账号`}
                                      className="h-7 pl-7 text-xs"
                                    />
                                  </div>
                                )}
                                {visibleAccounts.length > 0 && (
                                  <div
                                    className={cn(
                                      "flex flex-wrap items-center gap-1.5",
                                      collapsible && expanded && "max-h-48 overflow-y-auto pr-1",
                                    )}
                                  >
                                    {visibleAccounts.map((acct) => {
                                      const picked = boundSocialIds.has(acct.connectionId);
                                      const inactive = !isSocialConnectionActive(acct);
                                      const label =
                                        acct.displayName || acct.username || acct.connectionId;
                                      return (
                                        <button
                                          key={acct.connectionId}
                                          type="button"
                                          disabled={savingAccounts}
                                          onClick={() => void toggleSocial(acct)}
                                          className={cn(
                                            "cursor-pointer rounded-full px-2 py-0.5 text-[11px] transition-colors",
                                            picked
                                              ? "bg-primary text-primary-foreground"
                                              : inactive
                                                ? "bg-muted/70 text-muted-foreground/80 hover:text-foreground"
                                                : "bg-muted text-muted-foreground hover:text-foreground",
                                          )}
                                        >
                                          {label}
                                          {inactive ? " (需重新授权)" : ""}
                                        </button>
                                      );
                                    })}
                                  </div>
                                )}
                                {collapsible && expanded && visibleAccounts.length === 0 && (
                                  <div className="text-[11px] text-muted-foreground">
                                    没有匹配的账号
                                  </div>
                                )}
                                <div className="flex flex-wrap items-center gap-1.5">
                                  {collapsible && (
                                    <button
                                      type="button"
                                      onClick={toggleExpanded}
                                      className="inline-flex cursor-pointer items-center gap-0.5 rounded-full border border-border px-2 py-0.5 text-[11px] text-foreground hover:bg-muted"
                                    >
                                      {expanded ? (
                                        <>
                                          收起 <ChevronUp className="size-2.5" />
                                        </>
                                      ) : (
                                        <>
                                          展开全部 {poolForPlat.length} 个账号{" "}
                                          <ChevronDown className="size-2.5" />
                                        </>
                                      )}
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    disabled={Boolean(linkingKey)}
                                    onClick={() => void startDirectLink("social", plat)}
                                    className="inline-flex cursor-pointer items-center gap-0.5 rounded-full border border-dashed border-border px-2 py-0.5 text-[11px] text-muted-foreground hover:border-foreground/40 hover:text-foreground"
                                  >
                                    <Plus className="size-2.5" /> 新增账号
                                  </button>
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  {/* 广告账户 */}
                  <TooltipProvider delayDuration={150}>
                    <div className="space-y-2">
                      <div>
                        <div className="text-sm font-semibold text-foreground">广告账户</div>
                        <div className="text-xs text-muted-foreground">
                          可选，接入后可在工作台查看广告表现与做止损管理
                        </div>
                      </div>
                      <div className="grid gap-2.5 sm:grid-cols-2">
                        {(["meta", "tiktok"] as AdPlatform[]).map((plat) => {
                          const k = `ads:${plat}`;
                          const busy = linkingKey === k;
                          const poolForPlat = adPool.filter((a) => a.platform === plat);
                          const selectableForPlat = poolForPlat.filter(
                            (a) => !isAdAccountBlocked(a),
                          );
                          const allBlocked =
                            poolForPlat.length > 0 && selectableForPlat.length === 0;
                          const boundForPlat = selectableForPlat.filter((a) =>
                            boundAdKeys.has(`${a.platform}:${a.id}`),
                          );
                          const on = boundForPlat.length > 0;
                          const label = plat === "meta" ? "Meta 广告账户" : "TikTok 广告主";
                          const summary =
                            boundForPlat.length > 0
                              ? boundForPlat.map((a) => a.name || a.id).join(" · ")
                              : allBlocked
                                ? `已有 ${poolForPlat.length} 个已授权账户，暂不支持自动化`
                                : selectableForPlat.length > 0
                                  ? `已有 ${selectableForPlat.length} 个可用账户，点击关联`
                                  : "点击授权并关联广告账户";

                          const handleAdCardClick = async () => {
                            if (busy || savingAccounts || linkingKey || allBlocked) return;
                            if (poolForPlat.length === 0) {
                              void startDirectLink("ads", plat);
                              return;
                            }
                            if (!workspaceId) return;
                            const prev = boundAdKeys;
                            const next = new Set(prev);
                            if (on) {
                              for (const a of selectableForPlat) {
                                next.delete(`${a.platform}:${a.id}`);
                              }
                            } else {
                              for (const a of selectableForPlat) {
                                next.add(`${a.platform}:${a.id}`);
                              }
                            }
                            setBoundAdKeys(next);
                            setSavingAccounts(true);
                            try {
                              const ids = selectableForPlat
                                .filter((a) => next.has(`${a.platform}:${a.id}`))
                                .map((a) => a.id);
                              await adsApi.syncPlatformInWorkspace(
                                identity,
                                workspaceId,
                                plat,
                                ids,
                              );
                            } catch (err) {
                              setBoundAdKeys(prev);
                              onToast(err instanceof Error ? err.message : "保存广告账户绑定失败");
                              void loadAccountPools(workspaceId, { silent: true, scope: "ads" });
                            } finally {
                              setSavingAccounts(false);
                            }
                          };

                          const cardHeader = (
                            <button
                              type="button"
                              disabled={Boolean(linkingKey) || savingAccounts || allBlocked}
                              onClick={() => void handleAdCardClick()}
                              className={cn(
                                "flex w-full items-start justify-between gap-2 p-3 text-left",
                                allBlocked ? "pointer-events-none opacity-65" : "cursor-pointer",
                              )}
                            >
                              <div className="flex min-w-0 items-center gap-2.5">
                                <PlatformIcon platform={plat} className="size-5 shrink-0" />
                                <div className="min-w-0">
                                  <div className="text-sm font-medium text-foreground">{label}</div>
                                  <div className="mt-0.5 truncate text-[11px] text-muted-foreground">
                                    {summary}
                                  </div>
                                </div>
                              </div>
                              <Badge
                                variant={on ? "ok" : allBlocked ? "warn" : "outline"}
                                className="shrink-0"
                              >
                                {busy ? (
                                  <span className="inline-flex items-center gap-1">
                                    <Loader2 className="size-3 animate-spin" /> 授权中
                                  </span>
                                ) : on ? (
                                  "已关联"
                                ) : allBlocked ? (
                                  "暂不支持"
                                ) : (
                                  "关联"
                                )}
                              </Badge>
                            </button>
                          );

                          return (
                            <div
                              key={plat}
                              className={cn(
                                "rounded-xl border transition-colors",
                                on
                                  ? "border-primary bg-primary/5"
                                  : allBlocked
                                    ? "border-border/60 bg-muted/20"
                                    : "border-border hover:bg-muted/40",
                              )}
                            >
                              {allBlocked ? (
                                <Tooltip>
                                  <TooltipTrigger asChild>
                                    <span className="block w-full cursor-not-allowed">
                                      {cardHeader}
                                    </span>
                                  </TooltipTrigger>
                                  <TooltipContent>
                                    当前已授权的广告账户均暂不支持自动化，无法关联到空间
                                  </TooltipContent>
                                </Tooltip>
                              ) : (
                                cardHeader
                              )}

                              {poolForPlat.length > 0 && (
                                <div className="flex flex-wrap items-center gap-1.5 border-t border-border/50 px-3 py-2">
                                  {poolForPlat.map((acct) => {
                                    const blocked = isAdAccountBlocked(acct);
                                    const picked =
                                      !blocked && boundAdKeys.has(`${acct.platform}:${acct.id}`);
                                    if (blocked) {
                                      return (
                                        <Tooltip key={acct.id}>
                                          <TooltipTrigger asChild>
                                            <span className="inline-flex cursor-not-allowed">
                                              <button
                                                type="button"
                                                disabled
                                                aria-disabled="true"
                                                className="pointer-events-none rounded-full bg-muted/60 px-2 py-0.5 text-[11px] text-muted-foreground/60 line-through"
                                              >
                                                {acct.name || acct.id}
                                              </button>
                                            </span>
                                          </TooltipTrigger>
                                          <TooltipContent>{BLOCKED_AD_ACCOUNT_TIP}</TooltipContent>
                                        </Tooltip>
                                      );
                                    }
                                    return (
                                      <button
                                        key={acct.id}
                                        type="button"
                                        disabled={savingAccounts}
                                        onClick={() => void toggleAdAccount(acct)}
                                        className={cn(
                                          "cursor-pointer rounded-full px-2 py-0.5 text-[11px] transition-colors",
                                          picked
                                            ? "bg-primary text-primary-foreground"
                                            : "bg-muted text-muted-foreground hover:text-foreground",
                                        )}
                                      >
                                        {acct.name || acct.id}
                                      </button>
                                    );
                                  })}
                                  <button
                                    type="button"
                                    disabled={Boolean(linkingKey)}
                                    onClick={() => void startDirectLink("ads", plat)}
                                    className="inline-flex cursor-pointer items-center gap-0.5 rounded-full border border-dashed border-border px-2 py-0.5 text-[11px] text-muted-foreground hover:border-foreground/40 hover:text-foreground"
                                  >
                                    <Plus className="size-2.5" /> 新增授权
                                  </button>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  </TooltipProvider>
                </div>
              )}

              <div className="flex items-center justify-between border-t border-border/60 pt-4">
                <Button variant="ghost" onClick={() => setStep(0)}>
                  <ArrowLeft className="size-4" /> 上一步
                </Button>
                <Button onClick={() => void startAnalyze()}>
                  下一步：整理资料 <ArrowRight className="size-4" />
                </Button>
              </div>
            </>
          )}

          {/* STEP 3: 整理资料（真实后台阶段进度） */}
          {!loadingInitial && step === 2 && (
            <div className="mx-auto max-w-lg space-y-5 py-6">
              <div className="flex items-center gap-2.5">
                <Sparkles className="size-5 animate-pulse text-tide" />
                <h2 className="text-lg font-semibold text-foreground">
                  Lumi 正在读取并整理「{spaceName}」的品牌资料…
                </h2>
              </div>

              <div className="space-y-2.5">
                {progress.map((item) => (
                  <div
                    key={item.id}
                    className={cn(
                      "flex items-start gap-3 rounded-xl px-3.5 py-2.5 text-sm",
                      item.status === "done"
                        ? "bg-tide-soft/60 text-foreground"
                        : item.status === "running"
                          ? "bg-muted font-medium text-foreground"
                          : item.status === "error"
                            ? "bg-destructive/10 text-destructive"
                            : "text-muted-foreground",
                    )}
                  >
                    {item.status === "done" ? (
                      <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-tide" />
                    ) : item.status === "running" ? (
                      <Loader2 className="mt-0.5 size-4 shrink-0 animate-spin text-primary" />
                    ) : item.status === "error" ? (
                      <AlertCircle className="mt-0.5 size-4 shrink-0 text-destructive" />
                    ) : (
                      <span className="mt-0.5 size-4 shrink-0 rounded-full border border-border" />
                    )}
                    <div className="min-w-0">
                      <div>{item.label}</div>
                      {item.detail && (
                        <div className="mt-0.5 text-xs opacity-80">{item.detail}</div>
                      )}
                    </div>
                  </div>
                ))}
              </div>

              {analyzeError && (
                <div className="space-y-3 rounded-xl border border-destructive/30 bg-destructive/10 p-4 text-xs text-destructive">
                  <div className="font-medium">{analyzeError}</div>
                  <div className="flex flex-wrap gap-2">
                    <Button size="xs" variant="outline" onClick={() => void startAnalyze()}>
                      <RefreshCw className="size-3" /> 重试整理
                    </Button>
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={() => {
                        if (docs.length === 0) setDocs(FALLBACK_MANUAL_DOCS);
                        setStep(3);
                      }}
                    >
                      跳过整理，手动填写资料
                    </Button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* STEP 4: 核对资料 */}
          {!loadingInitial && step === 3 && (
            <>
              <div className="space-y-1">
                <h2 className="text-lg font-semibold text-foreground">核对整理好的资料</h2>
                <p className="text-xs text-muted-foreground">
                  确认后会写入当前工作区的品牌记忆，Lumi 后续写内容、回评论都会直接遵循这些口径
                </p>
              </div>

              <div className="space-y-2.5">
                <div className="text-xs font-semibold text-muted-foreground">
                  品牌资料 ({docs.length} 份)
                </div>
                {docs.map((d) => (
                  <div
                    key={d.id}
                    className="space-y-1.5 rounded-xl border border-border/70 bg-muted/25 p-3.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-foreground">{d.title}</span>
                        <span className="text-[11px] text-muted-foreground">来自：{d.from}</span>
                      </div>
                      <Button
                        size="xs"
                        variant="ghost"
                        onClick={() => setEditingDocId(editingDocId === d.id ? null : d.id)}
                      >
                        {editingDocId === d.id ? "完成" : "修改"}
                      </Button>
                    </div>
                    {editingDocId === d.id ? (
                      <textarea
                        rows={4}
                        value={d.body}
                        onChange={(e) =>
                          setDocs((prev) =>
                            prev.map((x) => (x.id === d.id ? { ...x, body: e.target.value } : x)),
                          )
                        }
                        className="w-full rounded-lg border border-input bg-background p-2.5 text-xs text-foreground outline-none focus-visible:border-ring"
                      />
                    ) : (
                      <p className="whitespace-pre-wrap text-xs leading-relaxed text-muted-foreground">
                        {d.body || "（尚未填写，点击右上角「修改」补充）"}
                      </p>
                    )}
                  </div>
                ))}
              </div>

              {qa.length > 0 && (
                <div className="space-y-2">
                  <div className="text-xs font-semibold text-muted-foreground">
                    已整理常见问答 ({qa.length} 条)
                  </div>
                  <div className="grid gap-2 sm:grid-cols-2">
                    {qa.map((item) => (
                      <div
                        key={`${item.q}:${item.a}`}
                        className="group relative space-y-1 rounded-xl bg-muted/40 p-3 text-xs"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="font-semibold text-foreground">{item.q}</div>
                          <button
                            type="button"
                            aria-label="删除问答"
                            onClick={() =>
                              setQa((prev) =>
                                prev.filter((x) => !(x.q === item.q && x.a === item.a)),
                              )
                            }
                            className="cursor-pointer text-muted-foreground opacity-60 hover:text-destructive hover:opacity-100"
                          >
                            <Trash2 className="size-3.5" />
                          </button>
                        </div>
                        <div className="text-muted-foreground">{item.a}</div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {accountPersonas.length > 0 && (
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between">
                    <div className="text-xs font-semibold text-foreground">
                      账号资料与人设（{accountPersonas.length} 个已绑定账号）
                    </div>
                    <span className="text-[11px] text-muted-foreground">
                      确认后写入「资产库 → 知识库 → 账号资料与人设」
                    </span>
                  </div>
                  <div className="space-y-2.5">
                    {accountPersonas.map((acc) => (
                      <div
                        key={acc.connectionId || acc.filename}
                        className="space-y-2 rounded-xl border border-border/70 p-3.5"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className="text-sm font-semibold text-foreground">
                              {acc.handle}
                            </span>
                            <Badge variant="outline" className="text-[10px]">
                              {acc.platform}
                            </Badge>
                            <Badge variant="secondary" className="text-[10px]">
                              {acc.from}
                            </Badge>
                          </div>
                          <button
                            type="button"
                            aria-label={`移除 ${acc.handle} 人设`}
                            onClick={() =>
                              setAccountPersonas((prev) =>
                                prev.filter((x) => x.connectionId !== acc.connectionId),
                              )
                            }
                            className="cursor-pointer text-muted-foreground opacity-60 hover:text-destructive hover:opacity-100"
                          >
                            <Trash2 className="size-3.5" />
                          </button>
                        </div>
                        <textarea
                          rows={3}
                          value={acc.body}
                          onChange={(e) =>
                            setAccountPersonas((prev) =>
                              prev.map((x) =>
                                x.connectionId === acc.connectionId
                                  ? { ...x, body: e.target.value }
                                  : x,
                              ),
                            )
                          }
                          className="w-full rounded-lg border border-input bg-background p-2.5 text-xs leading-relaxed text-foreground outline-none focus-visible:border-ring"
                        />
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {questions.length > 0 && (
                <div className="space-y-2.5">
                  <div className="text-xs font-semibold text-beacon">
                    有 {questions.length} 件事需要你拍板
                  </div>
                  {questions.map((item) => (
                    <div
                      key={item.id}
                      className="space-y-2 rounded-xl border border-border/70 p-3.5"
                    >
                      <div>
                        <div className="text-sm font-semibold text-foreground">{item.q}</div>
                        <div className="text-[11px] text-muted-foreground">{item.why}</div>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {item.opts.map((opt) => {
                          const picked = answers[item.id] === opt;
                          return (
                            <button
                              key={opt}
                              type="button"
                              onClick={() => setAnswers((a) => ({ ...a, [item.id]: opt }))}
                              className={cn(
                                "cursor-pointer rounded-full px-3 py-1 text-xs font-medium transition-colors",
                                picked
                                  ? "bg-primary text-primary-foreground"
                                  : "bg-muted text-muted-foreground hover:text-foreground",
                              )}
                            >
                              {opt}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              <div className="flex items-center justify-between border-t border-border/60 pt-4">
                <Button variant="ghost" onClick={() => setStep(1)}>
                  <ArrowLeft className="size-4" /> 返回关联账号
                </Button>
                <Button disabled={confirming} onClick={() => void handleConfirm()}>
                  {confirming ? (
                    <>
                      <Loader2 className="size-4 animate-spin" /> 正在保存…
                    </>
                  ) : (
                    <>
                      <Check className="size-4" /> 确认资料并完成
                    </>
                  )}
                </Button>
              </div>
            </>
          )}

          {/* 完成页 */}
          {!loadingInitial && step === 4 && (
            <div className="space-y-5 py-4">
              <div className="space-y-1.5">
                <Badge className="bg-tide-soft text-tide hover:bg-tide-soft">设置完成</Badge>
                <h2 className="text-xl font-semibold text-foreground">
                  「{spaceName}」已经准备好了
                </h2>
                <p className="text-xs text-muted-foreground">
                  已写入 {docs.filter((d) => d.body.trim()).length} 份品牌资料与 {qa.length}{" "}
                  条常见问答
                  {boundSocialIds.size > 0 ? `，已关联 ${boundSocialIds.size} 个海外社媒账号` : ""}
                  。
                </p>
              </div>

              <div className="flex flex-wrap gap-2 pt-2">
                <Button onClick={onGoNewTask}>去发起新任务</Button>
                <Button variant="outline" onClick={() => setStep(0)}>
                  <RefreshCw className="size-3.5" /> 修改资料并重新整理
                </Button>
                <Button variant="outline" onClick={() => setStep(3)}>
                  重新核对资料
                </Button>
                <Button variant="outline" onClick={onGoAssets}>
                  看资产库
                </Button>
                <Button variant="outline" onClick={onGoAccounts}>
                  看账号
                </Button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
