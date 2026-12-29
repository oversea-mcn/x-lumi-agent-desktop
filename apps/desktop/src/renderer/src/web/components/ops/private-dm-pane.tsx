import { ArrowUp, Check, ChevronDown, Loader2, Sparkles } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PrivateReplySourceBadge } from "@/components/ops/private-reply-source-badge";
import { needsChineseTranslation, TranslatedText } from "@/components/ops/translated-text";
import { PlatformIcon } from "@/components/platform-icon";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Switch } from "@/components/ui/switch";
import {
  ApiError,
  type Caller,
  type PrivateBotItem,
  type PrivateMessageItem,
  type PrivateThreadDetail,
  type PrivateThreadSummary,
  privateApi,
} from "@/lib/api";

const PLATFORM_NAMES: Record<string, string> = {
  whatsapp: "WhatsApp",
  telegram: "Telegram",
  discord: "Discord",
  whop: "Whop",
};

interface WorkspaceDmCache {
  bots: PrivateBotItem[];
  threads: PrivateThreadSummary[];
  selectedThreadId: string;
  autoReplyEnabled: boolean;
  details: Map<string, PrivateThreadDetail>;
}

const dmWorkspaceCache = new Map<string, WorkspaceDmCache>();

function ensureWorkspaceDmCache(workspaceId: string): WorkspaceDmCache {
  let entry = dmWorkspaceCache.get(workspaceId);
  if (!entry) {
    entry = {
      bots: [],
      threads: [],
      selectedThreadId: "",
      autoReplyEnabled: false,
      details: new Map(),
    };
    dmWorkspaceCache.set(workspaceId, entry);
  }
  return entry;
}

/**
 * 预热本地数据库中的私信列表与首条对话详情（全部走 probe=0 本地库查询，不触发任何上游网络探测），
 * 让首次或重复切换到「私信」Tab 时 0ms 直接渲染。
 */
export async function primePrivateDmWorkspaceCache(
  identity: Caller,
  workspaceId: string,
): Promise<{ pendingCount: number }> {
  const [botsRes, threadsRes] = await Promise.all([
    privateApi.listBots(identity, workspaceId, { probe: false }),
    privateApi.listThreads(identity, workspaceId, { status: "all" }),
  ]);
  const cache = ensureWorkspaceDmCache(workspaceId);
  cache.bots = botsRes.bots;
  cache.threads = threadsRes.threads;
  cache.autoReplyEnabled = Boolean(threadsRes.autoReplyEnabled);
  const targetId =
    cache.selectedThreadId && threadsRes.threads.some((t) => t.id === cache.selectedThreadId)
      ? cache.selectedThreadId
      : (threadsRes.threads[0]?.id ?? "");
  cache.selectedThreadId = targetId;

  if (targetId && !cache.details.has(targetId)) {
    try {
      const detail = await privateApi.getThread(identity, workspaceId, targetId);
      cache.details.set(targetId, detail);
    } catch {
      // 忽略详情预热错误，进入面板后再按需重试
    }
  }
  return { pendingCount: threadsRes.pendingCount };
}

function formatShortTime(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "";
  const d = new Date(ts);
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  if (sameDay) return `${hh}:${mm}`;
  return `${d.getMonth() + 1}/${d.getDate()} ${hh}:${mm}`;
}

function initialOf(name: string): string {
  const clean = (name || "访").trim();
  return Array.from(clean)[0]?.toUpperCase() ?? "访";
}

const resolvedAvatarCache = new Map<string, { url: string | null; expMs: number }>();
const inflightAvatarFetches = new Map<string, Promise<string | null>>();
const AVATAR_BLOB_TTL_MS = 60 * 60_000;
const AVATAR_EMPTY_TTL_MS = 5 * 60_000;

function resolveProxiedAvatar(identity: Caller, avatarUrl: string): Promise<string | null> {
  const existing = inflightAvatarFetches.get(avatarUrl);
  if (existing) return existing;

  const task = privateApi
    .fetchAvatarBlob(identity, avatarUrl)
    .then((blob) => {
      if (!blob) {
        resolvedAvatarCache.set(avatarUrl, {
          url: null,
          expMs: Date.now() + AVATAR_EMPTY_TTL_MS,
        });
        return null;
      }
      const prev = resolvedAvatarCache.get(avatarUrl);
      if (prev?.url?.startsWith("blob:")) {
        URL.revokeObjectURL(prev.url);
      }
      const objUrl = URL.createObjectURL(blob);
      resolvedAvatarCache.set(avatarUrl, {
        url: objUrl,
        expMs: Date.now() + AVATAR_BLOB_TTL_MS,
      });
      return objUrl;
    })
    .catch(() => null)
    .finally(() => {
      inflightAvatarFetches.delete(avatarUrl);
    });

  inflightAvatarFetches.set(avatarUrl, task);
  return task;
}

function CustomerAvatar({
  identity,
  senderName,
  platform,
  avatarUrl,
  size = "sm",
}: {
  identity: Caller;
  senderName: string;
  platform: string;
  avatarUrl?: string | null;
  size?: "sm" | "md";
}) {
  const raw = (avatarUrl ?? "").trim();
  const isDirectHttps = raw.startsWith("https://");
  const isApiProxy = raw.startsWith("/api/");

  const [resolvedSrc, setResolvedSrc] = useState<string | null>(() => {
    if (isDirectHttps) return raw;
    if (isApiProxy) {
      const hit = resolvedAvatarCache.get(raw);
      if (hit && hit.expMs > Date.now()) return hit.url;
    }
    return null;
  });
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
    if (!raw) {
      setResolvedSrc(null);
      return;
    }
    if (isDirectHttps) {
      setResolvedSrc(raw);
      return;
    }
    if (!isApiProxy) {
      setResolvedSrc(null);
      return;
    }
    const hit = resolvedAvatarCache.get(raw);
    if (hit && hit.expMs > Date.now()) {
      setResolvedSrc(hit.url);
      return;
    }
    let cancelled = false;
    void resolveProxiedAvatar(identity, raw).then((url) => {
      if (!cancelled) setResolvedSrc(url);
    });
    return () => {
      cancelled = true;
    };
  }, [identity, raw, isDirectHttps, isApiProxy]);

  const sizeCls = size === "md" ? "size-9 text-sm" : "size-8 text-xs";

  return (
    <span
      className={`relative grid shrink-0 place-items-center rounded-full bg-card font-semibold text-muted-foreground ring-1 ring-border ${sizeCls}`}
    >
      {resolvedSrc && !imgFailed ? (
        <img
          src={resolvedSrc}
          alt={senderName}
          onError={() => setImgFailed(true)}
          className="size-full rounded-full object-cover"
        />
      ) : (
        initialOf(senderName)
      )}
      <span className="absolute -right-0.5 -bottom-0.5 grid size-4 place-items-center rounded-full bg-card text-muted-foreground ring-1 ring-border">
        <PlatformIcon platform={platform} className="size-2.5" />
      </span>
    </span>
  );
}

function detectCustomerLanguage(texts: string[]): string {
  const sample = texts.join(" ").trim();
  if (!sample) return "—";
  if (/[\u3040-\u30ff]/u.test(sample)) return "日语";
  if (/[\uac00-\ud7af]/u.test(sample)) return "韩语";
  if (/[\u4e00-\u9fff]/u.test(sample)) {
    if (/[請問嗎個們這個會開連結發票報帳點裡謝謝專]/u.test(sample)) {
      return "繁体中文";
    }
    return "中文";
  }
  if (/[\u0600-\u06ff]/u.test(sample)) return "阿拉伯语";
  if (/[\u0400-\u04ff]/u.test(sample)) return "俄语";
  if (/[\u0e00-\u0e7f]/u.test(sample)) return "泰语";
  if (
    /[¿¡ñ]/iu.test(sample) ||
    /\b(hola|gracias|precio|env[ií]o|cu[aá]nto|tienen|ustedes|por favor|descuento)\b/iu.test(sample)
  ) {
    return "西班牙语";
  }
  if (/[ãõç]/iu.test(sample) || /\b(ol[aá]|obrigad[oa]|preço|vocês|quanto)\b/iu.test(sample)) {
    return "葡萄牙语";
  }
  if (
    /[œæ]/iu.test(sample) ||
    /\b(bonjour|merci|combien|livraison|vous|avec|prix)\b/iu.test(sample)
  ) {
    return "法语";
  }
  if (/[äöüß]/iu.test(sample) || /\b(hallo|danke|preis|versand|bitte|können)\b/iu.test(sample)) {
    return "德语";
  }
  if (/[a-zA-Z]/.test(sample)) return "英语";
  return "—";
}

function CustomerInfoContent({
  identity,
  senderName,
  senderHandle,
  avatarUrl,
  platform,
  botName,
  language,
}: {
  identity: Caller;
  senderName: string;
  senderHandle: string | null;
  avatarUrl?: string | null;
  platform: string;
  botName: string;
  language: string;
}) {
  return (
    <div className="space-y-5 p-5 text-sm">
      <h3 className="font-semibold text-foreground">买家信息</h3>

      <div className="flex items-center gap-3">
        <CustomerAvatar
          identity={identity}
          senderName={senderName}
          platform={platform}
          avatarUrl={avatarUrl}
          size="md"
        />
        <div className="min-w-0">
          <div className="truncate font-medium text-foreground">{senderName}</div>
          {senderHandle && (
            <div className="truncate text-xs text-muted-foreground">
              {senderHandle.startsWith("@") || senderHandle.startsWith("+")
                ? senderHandle
                : `@${senderHandle}`}
            </div>
          )}
        </div>
      </div>

      <dl className="space-y-3 text-[13px]">
        <div className="flex items-center justify-between gap-3">
          <dt className="shrink-0 whitespace-nowrap text-muted-foreground">平台</dt>
          <dd className="min-w-0 truncate text-right text-foreground">
            {PLATFORM_NAMES[platform] ?? platform}
          </dd>
        </div>
        <div className="flex items-center justify-between gap-3">
          <dt className="shrink-0 whitespace-nowrap text-muted-foreground">账号</dt>
          <dd className="min-w-0 truncate text-right text-foreground" title={botName || undefined}>
            {botName || "—"}
          </dd>
        </div>
        <div className="flex items-center justify-between gap-3">
          <dt className="shrink-0 whitespace-nowrap text-muted-foreground">语言</dt>
          <dd className="min-w-0 truncate text-right text-foreground">{language}</dd>
        </div>
      </dl>
    </div>
  );
}

export function PrivateDmPane({
  identity,
  role,
  workspaceId,
  onGoAccounts,
  onToast,
  onBadgeCountChange,
}: {
  identity: Caller;
  role?: string;
  workspaceId: string | null;
  onGoAccounts: () => void;
  onToast: (msg: string) => void;
  onBadgeCountChange?: (count: number) => void;
}) {
  const canAct = role !== "viewer";
  const initialCache = workspaceId ? dmWorkspaceCache.get(workspaceId) : undefined;

  const [statusFilter, setStatusFilter] = useState<"all" | "pending" | "handled">("all");
  const [botFilter, setBotFilter] = useState<string>("");
  const [botPopoverOpen, setBotPopoverOpen] = useState(false);

  const [bots, setBots] = useState<PrivateBotItem[]>(() => initialCache?.bots ?? []);
  const [allThreads, setAllThreads] = useState<PrivateThreadSummary[]>(
    () => initialCache?.threads ?? [],
  );
  const [autoReplyEnabled, setAutoReplyEnabled] = useState<boolean>(
    () => initialCache?.autoReplyEnabled ?? false,
  );
  const [togglingAutoReply, setTogglingAutoReply] = useState<boolean>(false);
  const togglingAutoReplyRef = useRef<boolean>(false);
  const [loadingList, setLoadingList] = useState<boolean>(() => !initialCache);

  const [selectedThreadId, setSelectedThreadId] = useState<string>(
    () => initialCache?.selectedThreadId || initialCache?.threads[0]?.id || "",
  );
  const [detail, setDetail] = useState<PrivateThreadDetail | null>(() => {
    const tid = initialCache?.selectedThreadId || initialCache?.threads[0]?.id || "";
    return tid ? (initialCache?.details.get(tid) ?? null) : null;
  });
  const [loadingDetail, setLoadingDetail] = useState<boolean>(false);

  const selectedThreadIdRef = useRef(selectedThreadId);
  selectedThreadIdRef.current = selectedThreadId;

  // 每条待处理消息的 AI 回复卡草稿修改缓存
  const [draftEdits, setDraftEdits] = useState<Record<string, string>>({});
  const [busyMsgId, setBusyMsgId] = useState<string | null>(null);
  const [translatingIds, setTranslatingIds] = useState<Set<string>>(() => new Set());
  const attemptedAutoTranslateRef = useRef<Set<string>>(new Set());

  // 底部纯人工回复框
  const [manualText, setManualText] = useState("");
  const [sendingManual, setSendingManual] = useState(false);

  const loadDetail = useCallback(
    async (tid: string, silent = false) => {
      if (!workspaceId || !tid) return;
      const cachedDetail = dmWorkspaceCache.get(workspaceId)?.details.get(tid) ?? null;
      if (cachedDetail && selectedThreadIdRef.current === tid) {
        setDetail(cachedDetail);
      }
      if (!silent && !cachedDetail) {
        setLoadingDetail(true);
      }
      try {
        const d = await privateApi.getThread(identity, workspaceId, tid);
        const cache = ensureWorkspaceDmCache(workspaceId);
        cache.details.set(tid, d);
        if (selectedThreadIdRef.current === tid) {
          setDetail(d);
        }
      } catch (err) {
        if (!silent && !cachedDetail) {
          onToast(err instanceof ApiError ? err.message : "加载对话失败");
        }
      } finally {
        if (!silent) setLoadingDetail(false);
      }
    },
    [identity, workspaceId, onToast],
  );

  const loadList = useCallback(async () => {
    if (!workspaceId) {
      setAllThreads([]);
      setBots([]);
      setLoadingList(false);
      return;
    }
    try {
      // 传入 { probe: false } 仅查本地数据库，绝不阻塞等待 Telegram/WhatsApp 上游网络探测
      const [botsRes, threadsRes] = await Promise.all([
        privateApi.listBots(identity, workspaceId, { probe: false }),
        privateApi.listThreads(identity, workspaceId, { status: "all" }),
      ]);
      const cache = ensureWorkspaceDmCache(workspaceId);
      cache.bots = botsRes.bots;
      cache.threads = threadsRes.threads;
      if (!togglingAutoReplyRef.current && threadsRes.autoReplyEnabled !== undefined) {
        cache.autoReplyEnabled = threadsRes.autoReplyEnabled;
        setAutoReplyEnabled(threadsRes.autoReplyEnabled);
      }

      setBots(botsRes.bots);
      setAllThreads(threadsRes.threads);
      onBadgeCountChange?.(threadsRes.pendingCount);

      // 首屏无缓存时直接在同一轮并发拉取首条会话详情，省掉两轮 React 渲染瀑布流
      const currentTid = selectedThreadIdRef.current;
      const nextTid =
        currentTid && threadsRes.threads.some((t) => t.id === currentTid)
          ? currentTid
          : (threadsRes.threads[0]?.id ?? "");
      if (nextTid) {
        cache.selectedThreadId = nextTid;
        if (nextTid !== currentTid) {
          selectedThreadIdRef.current = nextTid;
          setSelectedThreadId(nextTid);
        }
        if (!cache.details.has(nextTid)) {
          void loadDetail(nextTid);
        }
      }
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : "加载私信失败");
    } finally {
      setLoadingList(false);
    }
  }, [identity, workspaceId, onToast, onBadgeCountChange, loadDetail]);

  // 切换工作区时立即用该工作区的内存缓存兜底，再静默校验最新数据库状态
  useEffect(() => {
    if (!workspaceId) {
      setBots([]);
      setAllThreads([]);
      setAutoReplyEnabled(false);
      setSelectedThreadId("");
      setDetail(null);
      setLoadingList(false);
      return;
    }
    const cached = dmWorkspaceCache.get(workspaceId);
    if (cached) {
      setBots(cached.bots);
      setAllThreads(cached.threads);
      setAutoReplyEnabled(cached.autoReplyEnabled);
      const tid = cached.selectedThreadId || cached.threads[0]?.id || "";
      selectedThreadIdRef.current = tid;
      setSelectedThreadId(tid);
      setDetail(tid ? (cached.details.get(tid) ?? null) : null);
      setLoadingList(false);
    } else {
      setLoadingList(true);
    }
    void loadList();
    const timer = setInterval(() => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      void loadList();
    }, 2_000);
    return () => clearInterval(timer);
  }, [workspaceId, loadList]);

  const botScopedThreads = useMemo(
    () => (botFilter ? allThreads.filter((t) => t.botId === botFilter) : allThreads),
    [allThreads, botFilter],
  );

  const totalCount = botScopedThreads.length;
  const pendingCount = useMemo(
    () => botScopedThreads.filter((t) => t.pendingCount > 0).length,
    [botScopedThreads],
  );
  const handledCount = Math.max(0, totalCount - pendingCount);

  const botPendingCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const t of allThreads) {
      if (t.pendingCount > 0) {
        map.set(t.botId, (map.get(t.botId) ?? 0) + 1);
      }
    }
    return map;
  }, [allThreads]);

  const threads = useMemo(() => {
    if (statusFilter === "pending") return botScopedThreads.filter((t) => t.pendingCount > 0);
    if (statusFilter === "handled") return botScopedThreads.filter((t) => t.pendingCount === 0);
    return botScopedThreads;
  }, [botScopedThreads, statusFilter]);

  useEffect(() => {
    if (threads.length === 0) {
      selectedThreadIdRef.current = "";
      setSelectedThreadId("");
      setDetail(null);
      return;
    }
    if (!selectedThreadId || !threads.some((t) => t.id === selectedThreadId)) {
      const fallbackId = threads[0]?.id ?? "";
      selectedThreadIdRef.current = fallbackId;
      setSelectedThreadId(fallbackId);
      if (workspaceId && fallbackId) {
        ensureWorkspaceDmCache(workspaceId).selectedThreadId = fallbackId;
      }
    }
  }, [threads, selectedThreadId, workspaceId]);

  const hasDraftingMessage = useMemo(
    () =>
      Boolean(
        detail?.messages.some(
          (m) => m.direction === "inbound" && m.status === "new" && !m.draftText,
        ),
      ),
    [detail],
  );

  useEffect(() => {
    if (!selectedThreadId || !workspaceId) return;
    ensureWorkspaceDmCache(workspaceId).selectedThreadId = selectedThreadId;
    void loadDetail(selectedThreadId);
  }, [selectedThreadId, workspaceId, loadDetail]);

  useEffect(() => {
    if (!selectedThreadId) return;
    const intervalMs = hasDraftingMessage ? 1_500 : 2_000;
    const timer = setInterval(() => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      void loadDetail(selectedThreadId, true);
    }, intervalMs);
    return () => clearInterval(timer);
  }, [selectedThreadId, hasDraftingMessage, loadDetail]);

  const selectedSummary = useMemo(
    () => threads.find((t) => t.id === selectedThreadId) ?? null,
    [threads, selectedThreadId],
  );

  const selectedLanguage = useMemo(() => {
    const inboundTexts =
      detail?.thread.id === selectedThreadId
        ? detail.messages.filter((m) => m.direction === "inbound").map((m) => m.text)
        : [];
    if (inboundTexts.length > 0) {
      return detectCustomerLanguage(inboundTexts);
    }
    return selectedSummary?.lastMessageText
      ? detectCustomerLanguage([selectedSummary.lastMessageText])
      : "—";
  }, [detail, selectedThreadId, selectedSummary]);

  const activeBotFilterObj = useMemo(
    () => (botFilter ? (bots.find((b) => b.id === botFilter) ?? null) : null),
    [bots, botFilter],
  );

  const handleRestoreDraft = (msgId: string) => {
    setDraftEdits((prev) => {
      const next = { ...prev };
      delete next[msgId];
      return next;
    });
  };

  const handleRegenerateDraft = async (msg: PrivateMessageItem) => {
    if (!workspaceId || busyMsgId) return;
    setBusyMsgId(msg.id);
    try {
      const res = await privateApi.generateDraft(identity, workspaceId, msg.id);
      if (res.message?.draftText !== undefined && res.message?.draftText !== null) {
        setDraftEdits((prev) => {
          const next = { ...prev };
          delete next[msg.id];
          return next;
        });
      }
      await Promise.all([loadDetail(selectedThreadId, true), loadList()]);
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : "生成草稿失败");
    } finally {
      setBusyMsgId(null);
    }
  };

  const handleAuthorizeSend = async (msg: PrivateMessageItem) => {
    if (!workspaceId || busyMsgId) return;
    const text = (draftEdits[msg.id] ?? msg.draftText ?? "").trim();
    if (!text) {
      onToast("回复内容不能为空");
      return;
    }
    setBusyMsgId(msg.id);
    try {
      await privateApi.authorizeMessage(identity, workspaceId, msg.id, text);
      handleRestoreDraft(msg.id);
      await Promise.all([loadDetail(selectedThreadId, true), loadList()]);
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : "发送失败");
    } finally {
      setBusyMsgId(null);
    }
  };

  const handleIgnore = async (msg: PrivateMessageItem) => {
    if (!workspaceId || busyMsgId) return;
    setBusyMsgId(msg.id);
    try {
      await privateApi.ignoreMessage(identity, workspaceId, msg.id);
      handleRestoreDraft(msg.id);
      onToast("已标记不用回");
      await Promise.all([loadDetail(selectedThreadId, true), loadList()]);
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : "操作失败");
    } finally {
      setBusyMsgId(null);
    }
  };

  const handleManualReply = async () => {
    if (!workspaceId || !selectedThreadId || sendingManual) return;
    const text = manualText.trim();
    if (!text) return;
    setSendingManual(true);
    try {
      await privateApi.replyThread(identity, workspaceId, selectedThreadId, text);
      setManualText("");
      await Promise.all([loadDetail(selectedThreadId, true), loadList()]);
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : "发送失败");
    } finally {
      setSendingManual(false);
    }
  };

  const handleTranslateMessages = useCallback(
    async (ids: string[], silent = false) => {
      if (!workspaceId || !canAct) return;
      const targetIds = ids.filter((id) => id && !translatingIds.has(id));
      if (targetIds.length === 0) return;

      setTranslatingIds((prev) => {
        const next = new Set(prev);
        for (const id of targetIds) next.add(id);
        return next;
      });
      try {
        const res = await privateApi.translateMessages(identity, workspaceId, targetIds);
        const map = res.translations ?? {};
        if (Object.keys(map).length > 0) {
          setDetail((prev) => {
            if (!prev) return prev;
            const patched: PrivateThreadDetail = {
              ...prev,
              messages: prev.messages.map((m) => (map[m.id] ? { ...m, textZh: map[m.id] } : m)),
            };
            ensureWorkspaceDmCache(workspaceId).details.set(patched.thread.id, patched);
            return patched;
          });
          void loadList();
        } else if (!silent) {
          onToast("没拿到翻译结果，稍后再试");
        }
      } catch (err) {
        if (!silent) {
          onToast(err instanceof ApiError ? err.message : "翻译失败，稍后再试");
        }
      } finally {
        setTranslatingIds((prev) => {
          const next = new Set(prev);
          for (const id of targetIds) next.delete(id);
          return next;
        });
      }
    },
    [identity, workspaceId, canAct, translatingIds, loadList, onToast],
  );

  // 对齐原型：客户外语入站消息默认直接显示简体中文译文；历史或纯人工会话里尚未翻译的入站外语消息自动补译一次并落库缓存
  useEffect(() => {
    if (!canAct || !workspaceId || !detail || detail.thread.id !== selectedThreadId) return;
    const missingIds = detail.messages
      .filter(
        (m) =>
          m.direction === "inbound" &&
          m.status !== "new" &&
          !m.textZh &&
          needsChineseTranslation(m.text) &&
          !attemptedAutoTranslateRef.current.has(m.id),
      )
      .map((m) => m.id)
      .slice(0, 20);
    if (missingIds.length === 0) return;
    for (const id of missingIds) {
      attemptedAutoTranslateRef.current.add(id);
    }
    void handleTranslateMessages(missingIds, true);
  }, [canAct, workspaceId, detail, selectedThreadId, handleTranslateMessages]);

  const handleToggleAutoReply = async (nextEnabled: boolean) => {
    if (!workspaceId || !canAct || togglingAutoReplyRef.current) return;
    const prev = autoReplyEnabled;
    togglingAutoReplyRef.current = true;
    setTogglingAutoReply(true);
    setAutoReplyEnabled(nextEnabled);
    ensureWorkspaceDmCache(workspaceId).autoReplyEnabled = nextEnabled;
    try {
      const res = await privateApi.setAutoReply(identity, workspaceId, nextEnabled);
      setAutoReplyEnabled(res.autoReplyEnabled);
      ensureWorkspaceDmCache(workspaceId).autoReplyEnabled = res.autoReplyEnabled;
      onToast(res.autoReplyEnabled ? "已开启 AI 自动回复" : "已切换为人工确认后发送");
      void loadList();
    } catch (err) {
      setAutoReplyEnabled(prev);
      ensureWorkspaceDmCache(workspaceId).autoReplyEnabled = prev;
      onToast(err instanceof ApiError ? err.message : "更新自动回复开关失败");
    } finally {
      togglingAutoReplyRef.current = false;
      setTogglingAutoReply(false);
    }
  };

  if (!loadingList && bots.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-border/80 bg-card px-6 py-16 text-center">
        <p className="text-sm font-medium text-foreground">还没有接入私信渠道</p>
        <p className="max-w-md text-xs leading-relaxed text-muted-foreground">
          在「账号 → 私信渠道」接上 WhatsApp、Telegram 或 Discord 后，客户私信会统一汇总到这里。
        </p>
        <Button size="sm" className="mt-1" onClick={onGoAccounts}>
          去接入私信渠道
        </Button>
      </div>
    );
  }

  const filterPills: Array<{ id: "all" | "pending" | "handled"; label: string; count: number }> = [
    { id: "all", label: "全部", count: totalCount },
    { id: "pending", label: "待处理", count: pendingCount },
    { id: "handled", label: "已处理", count: handledCount },
  ];

  return (
    <div className="@container space-y-4" data-testid="ops-private-dm-pane">
      {/* 顶部筛选胶囊：全部 / 待处理 / 已处理 + 右侧 AI 自动回复开关 */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          {filterPills.map((item) => {
            const active = statusFilter === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setStatusFilter(item.id)}
                className={`inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border px-3.5 text-[12.5px] font-medium transition-colors ${
                  active
                    ? "border-foreground bg-foreground text-background"
                    : "border-border/80 bg-card text-muted-foreground hover:bg-muted/60 hover:text-foreground"
                }`}
              >
                <span>{item.label}</span>
                <span
                  className={`text-[11px] tabular-nums ${
                    active ? "text-background/75" : "text-muted-foreground"
                  }`}
                >
                  {item.count}
                </span>
              </button>
            );
          })}
        </div>

        {canAct && (
          <div className="inline-flex items-center gap-2 select-none">
            <label
              htmlFor="private-auto-reply-switch"
              className={`cursor-pointer text-xs transition-colors ${
                autoReplyEnabled ? "font-medium text-foreground" : "text-muted-foreground"
              }`}
            >
              AI 自动回复
            </label>
            <Switch
              id="private-auto-reply-switch"
              data-testid="private-auto-reply-switch"
              checked={autoReplyEnabled}
              disabled={togglingAutoReply}
              onCheckedChange={(checked) => void handleToggleAutoReply(checked)}
              aria-label="AI 自动回复"
            />
          </div>
        )}
      </div>

      {/* 原型三栏容器：276px 会话列表 | 对话与 AI 回复卡 | 236px 客户信息 */}
      <div className="soft-card grid h-[calc(100dvh-154px)] min-h-[460px] grid-rows-[150px_minmax(0,1fr)] overflow-hidden rounded-xl border border-border/80 bg-card @min-[630px]:grid-cols-[244px_minmax(0,1fr)] @min-[630px]:grid-rows-1 @min-[950px]:grid-cols-[276px_minmax(0,1fr)_236px]">
        {/* 左栏：对话列表 */}
        <div className="flex min-h-0 flex-col border-b border-border/60 @min-[630px]:border-r @min-[630px]:border-b-0">
          <div className="sticky top-0 z-10 flex items-center justify-between gap-2 border-b border-border/60 bg-card px-4 py-3">
            <span className="shrink-0 whitespace-nowrap text-xs text-muted-foreground">
              {threads.length} 个对话
            </span>

            <Popover open={botPopoverOpen} onOpenChange={setBotPopoverOpen}>
              <PopoverTrigger asChild>
                <button
                  type="button"
                  className="inline-flex max-w-[152px] cursor-pointer items-center gap-1 rounded-md border border-border bg-card px-2 py-0.5 text-xs text-muted-foreground transition-colors hover:text-foreground"
                >
                  <span className="truncate">
                    账号：{activeBotFilterObj ? activeBotFilterObj.name : "全部"}
                  </span>
                  <ChevronDown className="size-3 shrink-0" />
                </button>
              </PopoverTrigger>
              <PopoverContent align="end" className="w-56 p-1">
                <button
                  type="button"
                  onClick={() => {
                    setBotFilter("");
                    setBotPopoverOpen(false);
                  }}
                  className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-muted"
                >
                  <span className="font-medium text-foreground">全部账号</span>
                  {!botFilter && <Check className="size-3.5 text-foreground" />}
                </button>
                {bots.map((b) => {
                  const bPending = botPendingCounts.get(b.id) ?? 0;
                  const selected = botFilter === b.id;
                  return (
                    <button
                      key={b.id}
                      type="button"
                      onClick={() => {
                        setBotFilter(b.id);
                        setBotPopoverOpen(false);
                      }}
                      className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-muted"
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <PlatformIcon platform={b.platform} className="size-3.5 shrink-0" />
                        <span className="truncate text-foreground">{b.name}</span>
                      </span>
                      <span className="flex shrink-0 items-center gap-1.5">
                        {bPending > 0 && <Badge variant="warn">{bPending}</Badge>}
                        {selected && <Check className="size-3.5 text-foreground" />}
                      </span>
                    </button>
                  );
                })}
              </PopoverContent>
            </Popover>
          </div>

          <div className="min-h-0 flex-1 divide-y divide-border/50 overflow-y-auto">
            {loadingList ? (
              <div className="flex items-center justify-center gap-2 py-12 text-xs text-muted-foreground">
                <Loader2 className="size-3.5 animate-spin" /> 加载中…
              </div>
            ) : threads.length === 0 ? (
              <div className="px-4 py-12 text-center text-xs leading-relaxed text-muted-foreground">
                {statusFilter === "pending" ? "当前没有待处理的私信。" : "暂无私信对话。"}
              </div>
            ) : (
              threads.map((t) => {
                const active = t.id === selectedThreadId;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => {
                      selectedThreadIdRef.current = t.id;
                      setSelectedThreadId(t.id);
                    }}
                    className={`flex w-full cursor-pointer items-start gap-3 px-4 py-3.5 text-left transition-colors ${
                      active ? "bg-muted" : "hover:bg-muted/40"
                    }`}
                  >
                    <CustomerAvatar
                      identity={identity}
                      senderName={t.senderName}
                      platform={t.platform}
                      avatarUrl={t.senderAvatarUrl}
                      size="sm"
                    />

                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-sm font-medium text-foreground">
                          {t.senderName}
                        </span>
                        {t.pendingCount > 0 && (
                          <span
                            className="size-1.5 shrink-0 rounded-full bg-[var(--status-warn-fg)]"
                            title="待处理"
                          />
                        )}
                        <span className="ml-auto shrink-0 text-[11px] tabular-nums text-muted-foreground">
                          {formatShortTime(t.lastMessageAt)}
                        </span>
                      </div>

                      <div className="mt-0.5 truncate text-xs text-muted-foreground">
                        {t.botName}
                      </div>
                      <div className="mt-1 flex items-center gap-1.5 text-[13px] text-muted-foreground">
                        {t.lastMessageDirection === "outbound" && t.lastMessageText && (
                          <PrivateReplySourceBadge source={t.lastMessageReplySource} />
                        )}
                        <span className="min-w-0 truncate">
                          {(t.lastMessageDirection === "inbound"
                            ? t.lastMessageTextZh || t.lastMessageText
                            : t.lastMessageText) || "…"}
                        </span>
                      </div>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* 中栏：消息流 + 轻量 AI 回复卡 + 底部人工回复框 */}
        <div className="flex min-h-0 flex-col">
          {!selectedThreadId || !selectedSummary ? (
            <div className="grid flex-1 place-items-center px-6 text-center text-xs text-muted-foreground">
              从左侧选择一个对话
            </div>
          ) : loadingDetail && (!detail || detail.thread.id !== selectedThreadId) ? (
            <div className="flex flex-1 items-center justify-center gap-2 text-xs text-muted-foreground">
              <Loader2 className="size-4 animate-spin" /> 加载对话中…
            </div>
          ) : (
            <>
              <div className="flex items-center justify-between gap-3 border-b border-border/60 px-5 py-3.5">
                <div className="min-w-0">
                  <div className="truncate text-sm font-semibold text-foreground">
                    {detail?.thread.id === selectedThreadId
                      ? detail.thread.senderName
                      : selectedSummary.senderName}
                  </div>
                  <div className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
                    <span>发给</span>
                    <PlatformIcon platform={selectedSummary.platform} className="size-3.5" />
                    <span className="truncate">
                      {detail?.thread.id === selectedThreadId
                        ? (detail.bot?.name ?? selectedSummary.botName)
                        : selectedSummary.botName}
                    </span>
                  </div>
                </div>

                <div className="@min-[950px]:hidden shrink-0">
                  <Popover>
                    <PopoverTrigger asChild>
                      <Button variant="outline" size="xs">
                        买家信息
                      </Button>
                    </PopoverTrigger>
                    <PopoverContent align="end" className="w-64 p-0">
                      <CustomerInfoContent
                        identity={identity}
                        senderName={
                          detail?.thread.id === selectedThreadId
                            ? detail.thread.senderName
                            : selectedSummary.senderName
                        }
                        senderHandle={
                          detail?.thread.id === selectedThreadId
                            ? detail.thread.senderHandle
                            : selectedSummary.senderHandle
                        }
                        avatarUrl={
                          detail?.thread.id === selectedThreadId
                            ? (detail.thread.senderAvatarUrl ?? selectedSummary.senderAvatarUrl)
                            : selectedSummary.senderAvatarUrl
                        }
                        platform={selectedSummary.platform}
                        botName={
                          detail?.thread.id === selectedThreadId
                            ? (detail.bot?.name ?? selectedSummary.botName)
                            : selectedSummary.botName
                        }
                        language={selectedLanguage}
                      />
                    </PopoverContent>
                  </Popover>
                </div>
              </div>

              <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5">
                {(detail?.thread.id === selectedThreadId ? detail.messages : []).map((m) => {
                  const isOutbound = m.direction === "outbound";
                  const isPendingInbound =
                    m.direction === "inbound" &&
                    (m.status === "pending_auth" || m.status === "new" || m.status === "failed");
                  const busy = busyMsgId === m.id;
                  const originalDraft = (m.draftText ?? "").trim();
                  const draftValue = draftEdits[m.id] ?? m.draftText ?? "";
                  const isEditedDraft = Boolean(
                    originalDraft &&
                      draftEdits[m.id] !== undefined &&
                      draftValue.trim() !== originalDraft,
                  );

                  return (
                    <div key={m.id} className="space-y-2.5">
                      <div className={`flex flex-col ${isOutbound ? "items-end" : "items-start"}`}>
                        <div
                          className={`max-w-[82%] rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed break-words ${
                            isOutbound
                              ? "rounded-br-md bg-primary text-primary-foreground"
                              : "rounded-bl-md bg-muted text-foreground"
                          }`}
                        >
                          <TranslatedText
                            original={m.text}
                            translation={m.textZh}
                            sent={isOutbound}
                            translating={translatingIds.has(m.id)}
                            onRequestTranslate={
                              canAct ? () => void handleTranslateMessages([m.id]) : undefined
                            }
                            buttonClassName={
                              isOutbound
                                ? "text-primary-foreground/75 hover:text-primary-foreground"
                                : "text-muted-foreground hover:text-foreground"
                            }
                          />
                        </div>
                        <div className="mt-1 flex items-center gap-1.5 px-1 text-[11px] tabular-nums text-muted-foreground">
                          {isOutbound ? (
                            <>
                              <PrivateReplySourceBadge source={m.replySource} />
                              <span>{formatShortTime(m.createdAt)}</span>
                            </>
                          ) : (
                            <span>
                              {formatShortTime(m.createdAt)}
                              {m.status === "ignored" ? " · 不用回" : ""}
                            </span>
                          )}
                        </div>
                      </div>

                      {/* 轻量 AI 回复卡：直接确认标「AI」，改字确认标「人工修改」 */}
                      {isPendingInbound &&
                        (m.status === "new" && !m.draftText ? (
                          <div
                            data-testid={`private-auth-card-${m.id}`}
                            className="max-w-[86%] rounded-2xl border border-border/80 bg-card px-3.5 py-2.5 text-xs text-muted-foreground shadow-2xs"
                          >
                            <div className="flex items-center justify-between gap-3">
                              <span className="inline-flex items-center gap-1.5">
                                <Loader2 className="size-3.5 animate-spin text-foreground/70" />
                                AI 正在生成回复草稿…
                              </span>
                              {canAct && (
                                <div className="flex items-center gap-3">
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => void handleRegenerateDraft(m)}
                                    className="cursor-pointer transition-colors hover:text-foreground disabled:opacity-50"
                                  >
                                    立即生成
                                  </button>
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => void handleIgnore(m)}
                                    className="cursor-pointer transition-colors hover:text-foreground disabled:opacity-50"
                                  >
                                    不用回
                                  </button>
                                </div>
                              )}
                            </div>
                          </div>
                        ) : (
                          <div
                            data-testid={`private-auth-card-${m.id}`}
                            className="max-w-[86%] space-y-2.5 rounded-2xl border border-border/80 bg-card p-3.5 shadow-2xs"
                          >
                            <div className="flex items-center justify-between gap-2 text-xs">
                              <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
                                <Sparkles className="size-3.5 text-muted-foreground" />
                                {isEditedDraft ? "AI 回复草稿 · 已人工修改" : "AI 回复草稿"}
                              </span>
                              {isEditedDraft && (
                                <button
                                  type="button"
                                  onClick={() => handleRestoreDraft(m.id)}
                                  className="cursor-pointer text-muted-foreground underline hover:text-foreground"
                                >
                                  恢复原稿
                                </button>
                              )}
                            </div>

                            {m.reason && (
                              <p className="text-xs leading-relaxed text-muted-foreground">
                                {m.reason}
                              </p>
                            )}

                            {m.errorMessage && (
                              <p className="text-xs text-[var(--status-err-fg)]">
                                发送失败：{m.errorMessage}
                              </p>
                            )}

                            <textarea
                              value={draftValue}
                              onChange={(e) =>
                                setDraftEdits((prev) => ({
                                  ...prev,
                                  [m.id]: e.target.value,
                                }))
                              }
                              disabled={!canAct || busy}
                              rows={2}
                              placeholder="输入或生成回复内容…"
                              className="w-full resize-none rounded-xl border border-border/70 bg-muted/30 px-3 py-2 text-sm leading-relaxed text-foreground outline-none transition-colors focus:border-foreground/35 focus:bg-background"
                            />

                            {canAct && (
                              <div className="flex items-center justify-between gap-2">
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => void handleRegenerateDraft(m)}
                                  className="cursor-pointer text-xs text-muted-foreground transition-colors hover:text-foreground disabled:opacity-50"
                                >
                                  {busy ? "处理中…" : m.draftText ? "重新生成" : "AI 起草"}
                                </button>

                                <div className="flex items-center gap-1.5">
                                  <Button
                                    type="button"
                                    size="xs"
                                    variant="ghost"
                                    disabled={busy}
                                    onClick={() => void handleIgnore(m)}
                                  >
                                    不用回
                                  </Button>
                                  <Button
                                    type="button"
                                    size="xs"
                                    className="rounded-full px-3"
                                    disabled={busy || !draftValue.trim()}
                                    onClick={() => void handleAuthorizeSend(m)}
                                  >
                                    {busy && <Loader2 className="size-3 animate-spin" />}
                                    {isEditedDraft ? "修改并发送" : "确认发送"}
                                  </Button>
                                </div>
                              </div>
                            )}
                          </div>
                        ))}
                    </div>
                  );
                })}
              </div>

              {canAct && (
                <div className="shrink-0 p-4 pt-2">
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void handleManualReply();
                    }}
                    className="flex items-end gap-2 rounded-xl border border-border bg-card px-3.5 py-2.5 transition-colors focus-within:border-foreground/35"
                  >
                    <textarea
                      value={manualText}
                      onChange={(e) => setManualText(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !e.shiftKey) {
                          e.preventDefault();
                          void handleManualReply();
                        }
                      }}
                      rows={2}
                      disabled={sendingManual}
                      placeholder="直接人工回复（发送后标为「人工」）…"
                      className="max-h-32 min-h-[40px] flex-1 resize-none bg-transparent text-sm leading-relaxed text-foreground outline-none placeholder:text-muted-foreground"
                    />
                    <button
                      type="submit"
                      disabled={sendingManual || !manualText.trim()}
                      aria-label="发送"
                      className="grid size-7 shrink-0 cursor-pointer place-items-center rounded-lg bg-foreground text-background transition-opacity disabled:cursor-not-allowed disabled:bg-muted-foreground/25"
                    >
                      {sendingManual ? (
                        <Loader2 className="size-3.5 animate-spin" />
                      ) : (
                        <ArrowUp className="size-3.5" />
                      )}
                    </button>
                  </form>
                </div>
              )}
            </>
          )}
        </div>

        {/* 右栏：买家信息 */}
        <aside className="hidden min-h-0 overflow-y-auto border-l border-border/60 @min-[950px]:block">
          {selectedSummary ? (
            <CustomerInfoContent
              identity={identity}
              senderName={
                detail?.thread.id === selectedThreadId
                  ? detail.thread.senderName
                  : selectedSummary.senderName
              }
              senderHandle={
                detail?.thread.id === selectedThreadId
                  ? detail.thread.senderHandle
                  : selectedSummary.senderHandle
              }
              avatarUrl={
                detail?.thread.id === selectedThreadId
                  ? (detail.thread.senderAvatarUrl ?? selectedSummary.senderAvatarUrl)
                  : selectedSummary.senderAvatarUrl
              }
              platform={selectedSummary.platform}
              botName={
                detail?.thread.id === selectedThreadId
                  ? (detail.bot?.name ?? selectedSummary.botName)
                  : selectedSummary.botName
              }
              language={selectedLanguage}
            />
          ) : (
            <div className="p-5 text-xs text-muted-foreground">选择对话后查看买家信息</div>
          )}
        </aside>
      </div>
    </div>
  );
}
