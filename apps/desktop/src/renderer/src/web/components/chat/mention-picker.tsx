import { AtSign, FileText, Image as ImageIcon, Loader2, Play, Search, User, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { PlatformIcon } from "@/components/platform-icon";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import {
  type AssetInfo,
  assetsApi,
  type Caller,
  connectionsApi,
  type SocialConnection,
} from "@/lib/api";
import { type AtMentionMatch, detectAtMention, removeAtMentionToken } from "@/lib/mention";

type MentionTab = "media" | "doc" | "account";

const PLATFORM_LABELS: Record<string, string> = {
  tiktok: "TikTok",
  instagram: "Instagram",
  youtube: "YouTube",
  facebook: "Facebook",
  threads: "Threads",
  x: "X",
  pinterest: "Pinterest",
  linkedin: "LinkedIn",
};

export function platformLabel(platform: string): string {
  return PLATFORM_LABELS[platform.toLowerCase()] ?? platform;
}

export function accountDisplayLabel(conn: SocialConnection): string {
  if (conn.alias?.trim()) return conn.alias.trim();
  if (conn.displayName?.trim()) return conn.displayName.trim();
  if (conn.username?.trim()) {
    return conn.username.startsWith("@") ? conn.username : `@${conn.username}`;
  }
  return platformLabel(conn.platform);
}

/**
 * 统一管理输入框手动输入 `@` 触发 MentionPicker 的状态:
 * - 光标前出现 `@query` 自动弹出且保持输入框焦点继续筛选;
 * - 选中引用项后自动清掉触发的 `@query` 片段;
 * - 按 Esc 或删掉 `@`/输入空格自动收起。
 */
export function useAtMention(setText: (updater: (prev: string) => string) => void) {
  const [open, setOpen] = useState(false);
  const [trigger, setTrigger] = useState<AtMentionMatch | null>(null);

  const handleTextChange = (nextValue: string, cursor: number | null): boolean => {
    const match = detectAtMention(nextValue, cursor ?? nextValue.length);
    if (match) {
      setTrigger(match);
      setOpen(true);
      return true;
    }
    if (trigger) {
      setTrigger(null);
      setOpen(false);
    }
    return false;
  };

  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    if (!next) setTrigger(null);
  };

  const consumeTrigger = () => {
    if (trigger) {
      const range = trigger;
      setText((prev) => removeAtMentionToken(prev, range));
      setTrigger(null);
    }
    setOpen(false);
  };

  const close = () => {
    setOpen(false);
    setTrigger(null);
  };

  return {
    open,
    trigger,
    externalQuery: trigger ? trigger.query : undefined,
    preserveFocus: trigger !== null,
    handleTextChange,
    handleOpenChange,
    consumeTrigger,
    close,
  };
}

/** 把已选账号拼成给 Agent 的结构化目标账号行(带精确 connectionId)。 */
export function formatAccountsForPrompt(accounts: readonly SocialConnection[]): string {
  if (accounts.length === 0) return "";
  return `目标账号：${accounts
    .map(
      (c) =>
        `${platformLabel(c.platform)} ${accountDisplayLabel(c)} (connectionId: ${c.connectionId})`,
    )
    .join("、")}`;
}

function formatDuration(sec: number | null): string | null {
  if (sec === null || !Number.isFinite(sec) || sec <= 0) return null;
  const total = Math.round(sec);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

/** 已引用账号的紧凑标签条(与 DraftAttachmentStrip 配合展示在输入框上方)。 */
export function SelectedAccountsStrip({
  accounts,
  disabled,
  onRemove,
}: {
  accounts: readonly SocialConnection[];
  disabled?: boolean;
  onRemove: (connectionId: string) => void;
}) {
  if (accounts.length === 0) return null;
  return (
    <div className="mb-2 flex flex-wrap items-center gap-1.5">
      {accounts.map((conn) => (
        <span
          key={conn.connectionId}
          className="inline-flex items-center gap-1.5 rounded-lg border border-border/80 bg-muted/50 px-2 py-0.5 text-xs text-foreground"
        >
          <PlatformIcon platform={conn.platform} className="size-3.5" />
          <span className="max-w-36 truncate">{accountDisplayLabel(conn)}</span>
          <button
            type="button"
            disabled={disabled}
            onClick={() => onRemove(conn.connectionId)}
            aria-label={`移除 ${accountDisplayLabel(conn)}`}
            className="text-muted-foreground hover:text-foreground disabled:opacity-40 cursor-pointer"
          >
            <X className="size-3" />
          </button>
        </span>
      ))}
    </div>
  );
}

export interface MentionPickerProps {
  identity: Caller;
  workspaceId: string | null;
  disabled?: boolean;
  /** 已选中的资产 ID 列表(用于标注「已添加」防重复选) */
  selectedAssetIds: readonly string[];
  /** 已选中的账号 connectionId 列表(用于标注「已选择」防重复选) */
  selectedAccountIds: readonly string[];
  onSelectAsset: (asset: AssetInfo) => void;
  onSelectAccount: (conn: SocialConnection) => void;
  onError?: (message: string) => void;
  /** compact=true 时展示图标按钮(用于主会话/首页紧凑输入栏);false 时展示「@ 引用」文字按钮 */
  compact?: boolean;
  /** 受控打开状态(用于输入框键入 `@` 自动弹出) */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** 由输入框 `@query` 同步传入的搜索关键词 */
  externalQuery?: string;
  /** 为 true 时打开面板不抢走 textarea 焦点,方便继续打字筛选 */
  preserveFocus?: boolean;
}

const MENTION_CACHE_TTL_MS = 30_000;

interface CacheEntry<T> {
  data: T;
  fetchedAt: number;
}

const assetsCache = new Map<string, CacheEntry<AssetInfo[]>>();
const assetsInflight = new Map<string, Promise<AssetInfo[]>>();
const connectionsCache = new Map<string, CacheEntry<SocialConnection[]>>();
const connectionsInflight = new Map<string, Promise<SocialConnection[]>>();

function fetchWorkspaceAssets(identity: Caller, workspaceId: string): Promise<AssetInfo[]> {
  const inflight = assetsInflight.get(workspaceId);
  if (inflight) return inflight;
  const req = assetsApi
    .list(identity, workspaceId, { limit: 100 })
    .then((r) => {
      assetsCache.set(workspaceId, { data: r.assets, fetchedAt: Date.now() });
      return r.assets;
    })
    .finally(() => {
      assetsInflight.delete(workspaceId);
    });
  assetsInflight.set(workspaceId, req);
  return req;
}

function fetchWorkspaceConnections(
  identity: Caller,
  workspaceId: string,
): Promise<SocialConnection[]> {
  const inflight = connectionsInflight.get(workspaceId);
  if (inflight) return inflight;
  const req = connectionsApi
    .listForWorkspace(identity, workspaceId)
    .then((r) => {
      const active = r.connections.filter((c) => !c.disabled);
      connectionsCache.set(workspaceId, { data: active, fetchedAt: Date.now() });
      return active;
    })
    .finally(() => {
      connectionsInflight.delete(workspaceId);
    });
  connectionsInflight.set(workspaceId, req);
  return req;
}

/** 提前预热当前工作区的引用数据(如打开「新建发布」弹窗时调用),减少敲 `@` 时的等待。 */
export function prefetchMentions(identity: Caller, workspaceId: string | null): void {
  if (!workspaceId) return;
  const now = Date.now();
  const aEntry = assetsCache.get(workspaceId);
  if (!aEntry || now - aEntry.fetchedAt > MENTION_CACHE_TTL_MS) {
    void fetchWorkspaceAssets(identity, workspaceId).catch(() => {});
  }
  const cEntry = connectionsCache.get(workspaceId);
  if (!cEntry || now - cEntry.fetchedAt > MENTION_CACHE_TTL_MS) {
    void fetchWorkspaceConnections(identity, workspaceId).catch(() => {});
  }
}

/**
 * 统一的「@ 引用」双栏选择器(供主会话、首页新任务与工作台新建发布弹窗复用):
 * 顶部搜索 + 左栏真实分类(素材 / 资料 / 账号)+ 右栏明细列表。
 * 资产(本地 DB)与账号(远端社媒接口)独立加载并带 SWR 缓存,避免慢接口拖住素材展示。
 */
export function MentionPicker({
  identity,
  workspaceId,
  disabled,
  selectedAssetIds,
  selectedAccountIds,
  onSelectAsset,
  onSelectAccount,
  onError,
  compact = false,
  open: controlledOpen,
  onOpenChange: controlledOnOpenChange,
  externalQuery,
  preserveFocus = false,
}: MentionPickerProps) {
  const [internalOpen, setInternalOpen] = useState(false);
  const open = controlledOpen ?? internalOpen;
  const setOpen = (next: boolean) => {
    if (controlledOnOpenChange) controlledOnOpenChange(next);
    else setInternalOpen(next);
  };
  const [tab, setTab] = useState<MentionTab>("media");
  const [query, setQuery] = useState("");
  const [assets, setAssets] = useState<AssetInfo[]>(() =>
    workspaceId ? (assetsCache.get(workspaceId)?.data ?? []) : [],
  );
  const [connections, setConnections] = useState<SocialConnection[]>(() =>
    workspaceId ? (connectionsCache.get(workspaceId)?.data ?? []) : [],
  );
  const [loadingAssets, setLoadingAssets] = useState(false);
  const [loadingConnections, setLoadingConnections] = useState(false);

  const prevWsIdRef = useRef<string | null>(workspaceId);

  // 同步输入框 `@query` 到面板搜索词
  useEffect(() => {
    if (externalQuery !== undefined) {
      setQuery(externalQuery);
    }
  }, [externalQuery]);

  // 切换工作区时重置本地状态并命中新工作区缓存,避免跨工作区错引
  useEffect(() => {
    if (prevWsIdRef.current !== null && prevWsIdRef.current !== workspaceId) {
      setAssets(workspaceId ? (assetsCache.get(workspaceId)?.data ?? []) : []);
      setConnections(workspaceId ? (connectionsCache.get(workspaceId)?.data ?? []) : []);
      setLoadingAssets(false);
      setLoadingConnections(false);
      setQuery("");
      if (controlledOnOpenChange) controlledOnOpenChange(false);
      else setInternalOpen(false);
    }
    prevWsIdRef.current = workspaceId;
  }, [controlledOnOpenChange, workspaceId]);

  useEffect(() => {
    if (!open || !workspaceId) return;
    let cancelled = false;
    const now = Date.now();

    // 1. 资产(素材/资料): 本地库快路径,独立加载不被远端账号接口拖慢
    const cachedAssets = assetsCache.get(workspaceId);
    if (cachedAssets) {
      setAssets(cachedAssets.data);
    }
    if (!cachedAssets || now - cachedAssets.fetchedAt > MENTION_CACHE_TTL_MS) {
      if (!cachedAssets) setLoadingAssets(true);
      fetchWorkspaceAssets(identity, workspaceId)
        .then((list) => {
          if (!cancelled) setAssets(list);
        })
        .catch((err) => {
          if (!cancelled) onError?.(err instanceof Error ? err.message : "读取资产库失败");
        })
        .finally(() => {
          if (!cancelled) setLoadingAssets(false);
        });
    }

    // 2. 社媒账号: 需经网关查远端列表,独立后台拉取 + SWR 缓存
    const cachedConns = connectionsCache.get(workspaceId);
    if (cachedConns) {
      setConnections(cachedConns.data);
    }
    if (!cachedConns || now - cachedConns.fetchedAt > MENTION_CACHE_TTL_MS) {
      if (!cachedConns) setLoadingConnections(true);
      fetchWorkspaceConnections(identity, workspaceId)
        .then((list) => {
          if (!cancelled) setConnections(list);
        })
        .catch(() => {
          if (!cancelled && !cachedConns) setConnections([]);
        })
        .finally(() => {
          if (!cancelled) setLoadingConnections(false);
        });
    }

    return () => {
      cancelled = true;
    };
  }, [identity, onError, open, workspaceId]);

  const mediaAssets = useMemo(
    () => assets.filter((a) => a.kind === "image" || a.kind === "video"),
    [assets],
  );
  const docAssets = useMemo(() => assets.filter((a) => a.kind === "document"), [assets]);

  const q = query.trim().toLowerCase();
  const filteredMedia = useMemo(
    () => (q ? mediaAssets.filter((a) => a.name.toLowerCase().includes(q)) : mediaAssets),
    [mediaAssets, q],
  );
  const filteredDocs = useMemo(
    () => (q ? docAssets.filter((a) => a.name.toLowerCase().includes(q)) : docAssets),
    [docAssets, q],
  );
  const filteredAccounts = useMemo(
    () =>
      q
        ? connections.filter((c) =>
            `${accountDisplayLabel(c)} ${c.username ?? ""} ${platformLabel(c.platform)}`
              .toLowerCase()
              .includes(q),
          )
        : connections,
    [connections, q],
  );

  const selectedAssetSet = useMemo(() => new Set(selectedAssetIds), [selectedAssetIds]);
  const selectedAccountSet = useMemo(() => new Set(selectedAccountIds), [selectedAccountIds]);

  const tabs: {
    id: MentionTab;
    label: string;
    count: number;
    icon: typeof ImageIcon;
    badgeClass: string;
  }[] = [
    {
      id: "media",
      label: "素材",
      count: filteredMedia.length,
      icon: ImageIcon,
      badgeClass: "bg-[var(--status-warn-bg)] text-[var(--status-warn-fg)]",
    },
    {
      id: "doc",
      label: "资料",
      count: filteredDocs.length,
      icon: FileText,
      badgeClass: "bg-harbor/12 text-harbor",
    },
    {
      id: "account",
      label: "账号",
      count: filteredAccounts.length,
      icon: User,
      badgeClass: "bg-[var(--status-ok-bg)] text-[var(--status-ok-fg)]",
    },
  ];

  const triggerDisabled = Boolean(disabled || !workspaceId);

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setQuery("");
      }}
    >
      {compact ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <PopoverTrigger asChild>
              <button
                type="button"
                disabled={triggerDisabled}
                aria-label="引用素材、资料或账号"
                className="grid size-8 shrink-0 place-items-center rounded-xl text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-35 cursor-pointer"
              >
                <AtSign className="size-4" />
              </button>
            </PopoverTrigger>
          </TooltipTrigger>
          <TooltipContent side="top">引用素材、资料或账号</TooltipContent>
        </Tooltip>
      ) : (
        <PopoverTrigger asChild>
          <button
            type="button"
            disabled={triggerDisabled}
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-40 cursor-pointer"
          >
            <AtSign className="size-3.5" />
            <span>引用</span>
          </button>
        </PopoverTrigger>
      )}

      <PopoverContent
        align="start"
        side="top"
        sideOffset={8}
        onOpenAutoFocus={(e) => {
          if (preserveFocus) e.preventDefault();
        }}
        className="w-[460px] max-w-[calc(100vw-2rem)] overflow-hidden rounded-2xl p-0"
      >
        <div className="flex items-center gap-2 border-b border-border/60 px-3.5 py-2.5">
          <Search className="size-4 shrink-0 text-muted-foreground" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索"
            className="w-full bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
          />
        </div>

        <div className="flex h-64">
          <div className="w-32 shrink-0 space-y-1 border-r border-border/60 p-2">
            {tabs.map((t) => {
              const Icon = t.icon;
              const active = tab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setTab(t.id)}
                  className={`flex w-full items-center gap-2 rounded-xl px-2 py-2 text-xs transition-colors cursor-pointer ${
                    active
                      ? "bg-muted font-medium text-foreground"
                      : "text-muted-foreground hover:bg-muted/50 hover:text-foreground"
                  }`}
                >
                  <span
                    className={`grid size-6 shrink-0 place-items-center rounded-lg ${t.badgeClass}`}
                  >
                    <Icon className="size-3.5" />
                  </span>
                  <span className="flex-1 text-left">{t.label}</span>
                  <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                    {t.count}
                  </span>
                </button>
              );
            })}
          </div>

          <div
            className="flex-1 space-y-0.5 overflow-y-auto p-2"
            onWheel={(e) => e.stopPropagation()}
          >
            {(tab === "account" ? loadingConnections : loadingAssets) ? (
              <div className="flex h-full items-center justify-center gap-1.5 text-xs text-muted-foreground">
                <Loader2 className="size-3.5 animate-spin" />
                <span>加载中…</span>
              </div>
            ) : tab === "media" ? (
              filteredMedia.length === 0 ? (
                <div className="flex h-full items-center justify-center text-xs text-muted-foreground">
                  {q ? "没有匹配的素材" : "资产库里还没有图片或视频"}
                </div>
              ) : (
                filteredMedia.map((asset) => {
                  const already = selectedAssetSet.has(asset.id);
                  const dur = formatDuration(asset.durationSec);
                  const meta = asset.kind === "video" ? (dur ? `视频 · ${dur}` : "视频") : "图片";
                  return (
                    <button
                      key={asset.id}
                      type="button"
                      disabled={already}
                      onClick={() => {
                        onSelectAsset(asset);
                        setOpen(false);
                        setQuery("");
                      }}
                      className="flex w-full items-center gap-2.5 rounded-xl px-2 py-2 text-left text-xs transition-colors hover:bg-muted/70 disabled:opacity-45 cursor-pointer"
                    >
                      <span className="relative flex size-8 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-muted">
                        {asset.kind === "image" ? (
                          <img
                            src={asset.url}
                            alt={asset.name}
                            className="size-full object-cover"
                          />
                        ) : (
                          <span className="grid size-full place-items-center bg-slate-600 text-white">
                            <Play className="size-3.5 fill-current" />
                          </span>
                        )}
                      </span>
                      <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                        {asset.name}
                      </span>
                      <span className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">
                        {already ? "已添加" : meta}
                      </span>
                    </button>
                  );
                })
              )
            ) : tab === "doc" ? (
              filteredDocs.length === 0 ? (
                <div className="flex h-full items-center justify-center text-xs text-muted-foreground">
                  {q ? "没有匹配的资料" : "资产库里还没有文档资料"}
                </div>
              ) : (
                filteredDocs.map((asset) => {
                  const already = selectedAssetSet.has(asset.id);
                  return (
                    <button
                      key={asset.id}
                      type="button"
                      disabled={already}
                      onClick={() => {
                        onSelectAsset(asset);
                        setOpen(false);
                        setQuery("");
                      }}
                      className="flex w-full items-center gap-2.5 rounded-xl px-2 py-2 text-left text-xs transition-colors hover:bg-muted/70 disabled:opacity-45 cursor-pointer"
                    >
                      <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-harbor/10 text-harbor">
                        <FileText className="size-4" />
                      </span>
                      <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                        {asset.name}
                      </span>
                      <span className="shrink-0 text-[11px] text-muted-foreground">
                        {already ? "已添加" : "文档"}
                      </span>
                    </button>
                  );
                })
              )
            ) : filteredAccounts.length === 0 ? (
              <div className="flex h-full items-center justify-center text-xs text-muted-foreground">
                {q ? "没有匹配的账号" : "当前工作区尚未绑定社媒账号"}
              </div>
            ) : (
              filteredAccounts.map((conn) => {
                const already = selectedAccountSet.has(conn.connectionId);
                return (
                  <button
                    key={conn.connectionId}
                    type="button"
                    disabled={already}
                    onClick={() => {
                      onSelectAccount(conn);
                      setOpen(false);
                      setQuery("");
                    }}
                    className="flex w-full items-center gap-2.5 rounded-xl px-2 py-2 text-left text-xs transition-colors hover:bg-muted/70 disabled:opacity-45 cursor-pointer"
                  >
                    <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-muted/70">
                      <PlatformIcon platform={conn.platform} className="size-4" />
                    </span>
                    <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                      {accountDisplayLabel(conn)}
                    </span>
                    <span className="shrink-0 text-[11px] text-muted-foreground">
                      {already ? "已选择" : platformLabel(conn.platform)}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}
