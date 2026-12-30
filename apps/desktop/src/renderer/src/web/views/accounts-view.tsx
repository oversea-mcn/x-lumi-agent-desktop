import {
  AlertTriangle,
  Ban,
  Check,
  Copy,
  ExternalLink,
  FileText,
  FolderInput,
  Globe,
  Loader2,
  MoreHorizontal,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Search,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AccountAvatar } from "@/components/accounts/account-avatar";
import {
  AccountPersonaModal,
  findAccountPersonaDoc,
} from "@/components/accounts/account-persona-modal";
import { PrivateChannelsPane } from "@/components/accounts/private-channels-pane";
import { PlatformIcon } from "@/components/platform-icon";
import { Badge } from "@/components/ui/badge";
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
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  type AdAccountItem,
  type AdPlatform,
  type AdPlatformStatus,
  ApiError,
  adsApi,
  type Caller,
  connectionsApi,
  type KnowledgeDocItem,
  knowledgeApi,
  type Me,
  privateApi,
  type SocialConnection,
  type Workspace,
  type WorkspaceAdAccountsResult,
} from "@/lib/api";
import { useUiStore } from "@/store/ui";

const PLATFORM_LABELS: Record<string, string> = {
  tiktok: "TikTok",
  instagram: "Instagram",
  youtube: "YouTube",
  facebook: "Facebook",
  threads: "Threads",
  x: "X",
  pinterest: "Pinterest",
  linkedin: "LinkedIn",
  reddit: "Reddit",
  meta: "Meta",
};

const PLATFORM_ORDER = Object.keys(PLATFORM_LABELS);

const LANGUAGE_OPTIONS = [
  "英语",
  "繁中",
  "西语",
  "简中",
  "日语",
  "韩语",
  "印尼语",
  "法语",
  "德语",
  "葡语",
] as const;

/** 一次 OAuth 可能带出多个主页/账号、跨工作区可直接勾选复用的平台。 */
const MULTI_ACCOUNT_PLATFORMS = new Set(["facebook", "instagram", "linkedin"]);

const ADS_PLATFORMS: { id: AdPlatform; label: string }[] = [
  { id: "meta", label: "Meta 广告账户" },
  { id: "tiktok", label: "TikTok 广告主" },
];

const TIMEZONE_OPTIONS: { id: string; label: string; region: string }[] = [
  { id: "America/New_York", label: "纽约 (美东)", region: "美洲" },
  { id: "America/Chicago", label: "芝加哥 (美中)", region: "美洲" },
  { id: "America/Los_Angeles", label: "洛杉矶 (美西)", region: "美洲" },
  { id: "America/Toronto", label: "多伦多", region: "美洲" },
  { id: "America/Mexico_City", label: "墨西哥城", region: "美洲" },
  { id: "America/Sao_Paulo", label: "圣保罗", region: "美洲" },
  { id: "Europe/London", label: "伦敦", region: "欧洲" },
  { id: "Europe/Paris", label: "巴黎", region: "欧洲" },
  { id: "Europe/Madrid", label: "马德里", region: "欧洲" },
  { id: "Europe/Berlin", label: "柏林", region: "欧洲" },
  { id: "Asia/Dubai", label: "迪拜", region: "中东" },
  { id: "Asia/Singapore", label: "新加坡", region: "亚太" },
  { id: "Asia/Shanghai", label: "上海 / 北京", region: "亚太" },
  { id: "Asia/Taipei", label: "台北", region: "亚太" },
  { id: "Asia/Hong_Kong", label: "香港", region: "亚太" },
  { id: "Asia/Tokyo", label: "东京", region: "亚太" },
  { id: "Asia/Seoul", label: "首尔", region: "亚太" },
  { id: "Australia/Sydney", label: "悉尼", region: "亚太" },
  { id: "UTC", label: "UTC", region: "标准" },
];

function timezoneLabel(tz: string | null | undefined): string {
  if (!tz) return "未设置";
  const found = TIMEZONE_OPTIONS.find((o) => o.id === tz);
  return found ? found.label : tz;
}

const ERROR_TEXT: Record<string, string> = {
  denied: "你在授权页点了取消",
  expired: "授权等待超时了，重新点一次连接",
  plan_required: "当前套餐暂不支持连接这个平台",
  no_pages: "这个账号下没有可管理的主页",
  no_boards: "这个 Pinterest 账号下还没有画板，先去建一个画板再试",
  no_account: "没在这个账号下找到可连接的频道或主页",
  no_business: "这个账号下没有可用的商务管理平台",
  exchange_failed: "授权没完成，稍后重试",
};

function platformLabel(platform: string): string {
  return PLATFORM_LABELS[platform.toLowerCase()] ?? platform;
}

function platformRank(platform: string): number {
  const idx = PLATFORM_ORDER.indexOf(platform.toLowerCase());
  return idx === -1 ? PLATFORM_ORDER.length : idx;
}

function errorText(code: string | null): string {
  if (!code) return "没连上，稍后再试";
  return ERROR_TEXT[code] ?? "没连上，稍后再试";
}

function isConnectionActive(conn: SocialConnection): boolean {
  return !conn.status || conn.status === "linked" || conn.status === "active";
}

function connectionName(conn: SocialConnection): string {
  return conn.displayName || conn.username || conn.connectionId;
}

function connectionHandle(conn: SocialConnection): string {
  return conn.username ? `@${conn.username.replace(/^@/, "")}` : "";
}

function safeHttpUrl(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.toString() : null;
  } catch {
    return null;
  }
}

function adAccountBadge(acc: AdAccountItem): { variant: "ok" | "warn" | "err"; text: string } {
  if (acc.platform === "meta" && acc.isAdsMcpEnabled === false) {
    return { variant: "warn", text: "暂不支持自动化" };
  }
  const st = (acc.accountStatus ?? "").toUpperCase();
  if (st === "DISABLED" || st === "STATUS_DISABLE" || st === "2") {
    return { variant: "err", text: "已停用" };
  }
  if (st && st !== "ACTIVE" && st !== "STATUS_ENABLE" && st !== "1") {
    return { variant: "warn", text: "状态异常" };
  }
  return { variant: "ok", text: "正常" };
}

export interface AccountsViewProps {
  identity: Caller;
  role: Me["role"];
  workspaceId: string | null;
  workspaceName: string | null;
  workspaces: Workspace[];
  onCreatePost?: (prompt: string) => void;
  onToast: (msg: string) => void;
}

export function AccountsView({
  identity,
  role,
  workspaceId,
  workspaceName,
  workspaces,
  onToast,
}: AccountsViewProps) {
  const tab = useUiStore((s) => s.accountsTab);
  const setTab = useUiStore((s) => s.setAccountsTab);
  const [chatCount, setChatCount] = useState(0);
  const [chatAddOpen, setChatAddOpen] = useState(false);
  const [chatRefreshNonce, setChatRefreshNonce] = useState(0);

  // 社媒账号状态(connections = 当前空间已绑定,pool = 租户完整账号池)
  const [connections, setConnections] = useState<SocialConnection[]>([]);
  const [pool, setPool] = useState<SocialConnection[]>([]);
  const [platforms, setPlatforms] = useState<string[]>([]);
  const [profilesById, setProfilesById] = useState<Record<string, { followers: number | null }>>(
    {},
  );
  const [profilesLoading, setProfilesLoading] = useState(false);
  const [socialLoading, setSocialLoading] = useState(true);
  const [socialError, setSocialError] = useState<string | null>(null);
  const [recentIds, setRecentIds] = useState<Set<string>>(new Set());
  const [pf, setPf] = useState<string>("");
  const [q, setQ] = useState("");
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const [busyConnId, setBusyConnId] = useState<string | null>(null);

  // 账号设置子弹窗状态(备注 / 时区 / 跨空间转移,社媒与广告共用)
  type ActionTarget =
    | { kind: "social"; conn: SocialConnection }
    | { kind: "ads"; acc: AdAccountItem };
  const [renameTarget, setRenameTarget] = useState<ActionTarget | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [tzTarget, setTzTarget] = useState<SocialConnection | null>(null);
  const [tzQuery, setTzQuery] = useState("");
  const [transferTarget, setTransferTarget] = useState<ActionTarget | null>(null);
  const [transferDestId, setTransferDestId] = useState<string>("");
  const [transferMode, setTransferMode] = useState<"copy" | "move">("copy");
  const [actionSaving, setActionSaving] = useState(false);

  // 多账号选择弹窗状态(社媒)
  const [pickerPlatform, setPickerPlatform] = useState<string | null>(null);
  const [pickerSelected, setPickerSelected] = useState<Set<string>>(new Set());
  const [pickerQuery, setPickerQuery] = useState("");
  const [pickerSaving, setPickerSaving] = useState(false);

  // 广告账户状态(adsData.accounts = 当前空间已选,adsData.pool = 租户完整广告账户池)
  const [adsData, setAdsData] = useState<WorkspaceAdAccountsResult | null>(null);
  const [adsLoading, setAdsLoading] = useState(true);
  const [adsError, setAdsError] = useState<string | null>(null);
  const [adPickerPlatform, setAdPickerPlatform] = useState<AdPlatform | null>(null);
  const [adPickerSelected, setAdPickerSelected] = useState<Set<string>>(new Set());
  const [adPickerSaving, setAdPickerSaving] = useState(false);

  // 账号人设文档（来自工作区知识库 area === "account"，原地编辑双向同步）
  const [personaDocs, setPersonaDocs] = useState<KnowledgeDocItem[]>([]);
  const [personaTarget, setPersonaTarget] = useState<SocialConnection | null>(null);

  // 弹窗授权共享状态
  const [linkingKey, setLinkingKey] = useState<string | null>(null);
  const [addOpen, setAddOpen] = useState(false);

  const cleanupRef = useRef<(() => void) | null>(null);
  const linkingRef = useRef(false);
  const socialSeqRef = useRef(0);
  const adsSeqRef = useRef(0);
  const personaSeqRef = useRef(0);
  const workspaceIdRef = useRef(workspaceId);
  workspaceIdRef.current = workspaceId;
  const canLink = role !== "viewer";
  const wsLabel = workspaceName || "当前空间";

  const refreshPersonas = useCallback(
    async (targetWsId: string | null = workspaceIdRef.current) => {
      const seq = ++personaSeqRef.current;
      if (!targetWsId) {
        setPersonaDocs([]);
        return;
      }
      try {
        const list = await knowledgeApi.list(identity, targetWsId);
        if (seq === personaSeqRef.current && workspaceIdRef.current === targetWsId) {
          setPersonaDocs(list.filter((d) => d.area === "account"));
        }
      } catch {
        // 读取知识库失败不阻断账号列表渲染
      }
    },
    [identity],
  );

  const refreshSocial = useCallback(
    async (
      targetWsId: string | null = workspaceIdRef.current,
    ): Promise<{
      connections: SocialConnection[];
      pool: SocialConnection[];
    } | null> => {
      const seq = ++socialSeqRef.current;
      if (!targetWsId) {
        setConnections([]);
        setSocialLoading(false);
        setSocialError(null);
        return null;
      }
      setSocialLoading(true);
      setSocialError(null);
      try {
        const [payload, supported] = await Promise.all([
          connectionsApi.listForWorkspace(identity, targetWsId),
          connectionsApi.platforms(identity).catch(() => [] as string[]),
        ]);
        if (seq !== socialSeqRef.current || workspaceIdRef.current !== targetWsId) {
          return null;
        }
        setConnections(payload.connections);
        setPool(payload.pool);
        setPlatforms([...supported].sort((a, b) => platformRank(a) - platformRank(b)));
        // 异步补拉各账号粉丝数,不阻塞首屏列表渲染
        if (payload.connections.length > 0) {
          setProfilesLoading(true);
          connectionsApi
            .fetchProfiles(identity, targetWsId)
            .then((map) => {
              if (seq === socialSeqRef.current && workspaceIdRef.current === targetWsId) {
                setProfilesById(map);
              }
            })
            .catch(() => {})
            .finally(() => {
              if (seq === socialSeqRef.current && workspaceIdRef.current === targetWsId) {
                setProfilesLoading(false);
              }
            });
        } else {
          setProfilesById({});
          setProfilesLoading(false);
        }
        return payload;
      } catch (err) {
        if (seq !== socialSeqRef.current || workspaceIdRef.current !== targetWsId) {
          return null;
        }
        setSocialError(err instanceof ApiError ? err.message : "加载账号列表失败");
        return null;
      } finally {
        if (seq === socialSeqRef.current && workspaceIdRef.current === targetWsId) {
          setSocialLoading(false);
        }
      }
    },
    [identity],
  );

  const refreshAds = useCallback(
    async (
      targetWsId: string | null = workspaceIdRef.current,
    ): Promise<WorkspaceAdAccountsResult | null> => {
      const seq = ++adsSeqRef.current;
      if (!targetWsId) {
        setAdsData(null);
        setAdsLoading(false);
        setAdsError(null);
        return null;
      }
      setAdsLoading(true);
      setAdsError(null);
      try {
        const data = await adsApi.listForWorkspace(identity, targetWsId);
        if (seq !== adsSeqRef.current || workspaceIdRef.current !== targetWsId) return null;
        setAdsData(data);
        return data;
      } catch (err) {
        if (seq !== adsSeqRef.current || workspaceIdRef.current !== targetWsId) return null;
        setAdsError(err instanceof ApiError ? err.message : "加载广告账户失败");
        return null;
      } finally {
        if (seq === adsSeqRef.current && workspaceIdRef.current === targetWsId) {
          setAdsLoading(false);
        }
      }
    },
    [identity],
  );

  useEffect(() => {
    setConnections([]);
    setProfilesById({});
    setProfilesLoading(false);
    setSocialError(null);
    setRecentIds(new Set());
    setPickerPlatform(null);
    setPickerQuery("");
    setAdsData(null);
    setAdsError(null);
    setAdPickerPlatform(null);
    setOpenMenuId(null);
    setRenameTarget(null);
    setTzTarget(null);
    setTransferTarget(null);
    setPersonaTarget(null);
    setPersonaDocs([]);
    void refreshSocial(workspaceId);
    void refreshAds(workspaceId);
    void refreshPersonas(workspaceId);
    if (workspaceId) {
      privateApi
        .listBots(identity, workspaceId, { probe: false })
        .then((res) => {
          if (workspaceIdRef.current === workspaceId) setChatCount(res.bots.length);
        })
        .catch(() => {
          if (workspaceIdRef.current === workspaceId) setChatCount(0);
        });
    } else {
      setChatCount(0);
    }
  }, [workspaceId, identity, refreshSocial, refreshAds, refreshPersonas]);

  useEffect(() => {
    return () => {
      cleanupRef.current?.();
      cleanupRef.current = null;
    };
  }, []);

  const closePicker = useCallback(() => {
    setPickerPlatform(null);
    setPickerQuery("");
  }, []);

  const openPicker = useCallback(
    (
      platform: string,
      latestConnections: SocialConnection[] = connections,
      latestPool: SocialConnection[] = pool,
    ) => {
      const key = platform.toLowerCase();
      const boundInPlatform = latestConnections
        .filter((c) => c.platform.toLowerCase() === key)
        .map((c) => c.connectionId);
      const poolInPlatform = latestPool.filter((c) => c.platform.toLowerCase() === key);
      // 当前空间还没选过且池子里刚好只有 1 个账号时默认帮勾上,多个时让用户自主勾选
      const initial =
        boundInPlatform.length > 0
          ? boundInPlatform
          : poolInPlatform.length === 1 && poolInPlatform[0]
            ? [poolInPlatform[0].connectionId]
            : [];
      setPickerSelected(new Set(initial));
      setPickerQuery("");
      setPickerPlatform(key);
    },
    [connections, pool],
  );

  const togglePickerId = (id: string) => {
    setPickerSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const savePicker = async () => {
    const targetWsId = workspaceIdRef.current;
    if (!pickerPlatform || !targetWsId || pickerSaving) return;
    setPickerSaving(true);
    try {
      const ids = [...pickerSelected];
      await connectionsApi.syncPlatformInWorkspace(identity, targetWsId, pickerPlatform, ids);
      if (workspaceIdRef.current !== targetWsId) return;
      setRecentIds(new Set(ids));
      closePicker();
      onToast(
        ids.length > 0
          ? `已将 ${ids.length} 个 ${platformLabel(pickerPlatform)} 账号保存到「${wsLabel}」`
          : `已清空「${wsLabel}」的 ${platformLabel(pickerPlatform)} 账号`,
      );
      await refreshSocial();
    } catch (err) {
      if (workspaceIdRef.current === targetWsId) {
        onToast(err instanceof ApiError ? err.message : "保存账号选择失败，稍后再试");
      }
    } finally {
      setPickerSaving(false);
    }
  };

  const handleUnbind = async (conn: SocialConnection) => {
    const targetWsId = workspaceIdRef.current;
    if (!targetWsId || busyConnId) return;
    setOpenMenuId(null);
    setBusyConnId(conn.connectionId);
    try {
      await connectionsApi.unbindFromWorkspace(identity, targetWsId, conn.connectionId);
      if (workspaceIdRef.current !== targetWsId) return;
      onToast(`已将 ${conn.alias || connectionName(conn)} 移出「${wsLabel}」`);
      await refreshSocial(targetWsId);
    } catch (err) {
      if (workspaceIdRef.current === targetWsId) {
        onToast(err instanceof ApiError ? err.message : "移出账号失败，稍后再试");
      }
    } finally {
      setBusyConnId(null);
    }
  };

  const handleToggleDisabled = async (conn: SocialConnection) => {
    const targetWsId = workspaceIdRef.current;
    if (!targetWsId || busyConnId) return;
    setOpenMenuId(null);
    setBusyConnId(conn.connectionId);
    const nextDisabled = !conn.disabled;
    try {
      await connectionsApi.updateInWorkspace(identity, targetWsId, conn.connectionId, {
        disabled: nextDisabled,
      });
      if (workspaceIdRef.current !== targetWsId) return;
      onToast(
        nextDisabled
          ? `${conn.alias || connectionName(conn)} 已暂停发布`
          : `${conn.alias || connectionName(conn)} 已恢复发布`,
      );
      await refreshSocial(targetWsId);
    } catch (err) {
      if (workspaceIdRef.current === targetWsId) {
        onToast(err instanceof ApiError ? err.message : "更新状态失败，稍后再试");
      }
    } finally {
      setBusyConnId(null);
    }
  };

  const openAdPicker = useCallback(
    (platform: AdPlatform, latestData: WorkspaceAdAccountsResult | null = adsData) => {
      const boundInPlatform = (latestData?.accounts ?? [])
        .filter(
          (a) => a.platform === platform && !(a.platform === "meta" && a.isAdsMcpEnabled === false),
        )
        .map((a) => a.id);
      const selectableInPlatform = (latestData?.pool ?? []).filter(
        (a) => a.platform === platform && !(a.platform === "meta" && a.isAdsMcpEnabled === false),
      );
      const initial =
        boundInPlatform.length > 0
          ? boundInPlatform
          : selectableInPlatform.length === 1 && selectableInPlatform[0]
            ? [selectableInPlatform[0].id]
            : [];
      setAdPickerSelected(new Set(initial));
      setAdPickerPlatform(platform);
    },
    [adsData],
  );

  const toggleAdPickerId = (id: string) => {
    setAdPickerSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const saveAdPicker = async () => {
    const targetWsId = workspaceIdRef.current;
    if (!adPickerPlatform || !targetWsId || adPickerSaving) return;
    setAdPickerSaving(true);
    try {
      const blockedIds = new Set(
        (adsData?.pool ?? [])
          .filter(
            (a) =>
              a.platform === adPickerPlatform &&
              a.platform === "meta" &&
              a.isAdsMcpEnabled === false,
          )
          .map((a) => a.id),
      );
      const ids = [...adPickerSelected].filter((id) => !blockedIds.has(id));
      await adsApi.syncPlatformInWorkspace(identity, targetWsId, adPickerPlatform, ids);
      if (workspaceIdRef.current !== targetWsId) return;
      setAdPickerPlatform(null);
      onToast(
        ids.length > 0
          ? `已将 ${ids.length} 个 ${platformLabel(adPickerPlatform)} 广告账户保存到「${wsLabel}」`
          : `已清空「${wsLabel}」的 ${platformLabel(adPickerPlatform)} 广告账户`,
      );
      await refreshAds(targetWsId);
    } catch (err) {
      if (workspaceIdRef.current === targetWsId) {
        onToast(err instanceof ApiError ? err.message : "保存广告账户选择失败，稍后再试");
      }
    } finally {
      setAdPickerSaving(false);
    }
  };

  const handleUnbindAd = async (acc: AdAccountItem) => {
    const targetWsId = workspaceIdRef.current;
    if (!targetWsId || busyConnId) return;
    const key = `ads:${acc.platform}:${acc.id}`;
    setOpenMenuId(null);
    setBusyConnId(key);
    try {
      await adsApi.unbindFromWorkspace(identity, targetWsId, acc.platform, acc.id);
      if (workspaceIdRef.current !== targetWsId) return;
      onToast(`已将 ${acc.alias || acc.name} 移出「${wsLabel}」`);
      await refreshAds(targetWsId);
    } catch (err) {
      if (workspaceIdRef.current === targetWsId) {
        onToast(err instanceof ApiError ? err.message : "移出广告账户失败，稍后再试");
      }
    } finally {
      setBusyConnId(null);
    }
  };

  const handleToggleAdDisabled = async (acc: AdAccountItem) => {
    const targetWsId = workspaceIdRef.current;
    if (!targetWsId || busyConnId) return;
    const key = `ads:${acc.platform}:${acc.id}`;
    setOpenMenuId(null);
    setBusyConnId(key);
    const nextDisabled = !acc.disabled;
    try {
      await adsApi.updateInWorkspace(identity, targetWsId, acc.platform, acc.id, {
        disabled: nextDisabled,
      });
      if (workspaceIdRef.current !== targetWsId) return;
      onToast(
        nextDisabled
          ? `${acc.alias || acc.name} 已暂停投放`
          : `${acc.alias || acc.name} 已恢复投放`,
      );
      await refreshAds(targetWsId);
    } catch (err) {
      if (workspaceIdRef.current === targetWsId) {
        onToast(err instanceof ApiError ? err.message : "更新状态失败，稍后再试");
      }
    } finally {
      setBusyConnId(null);
    }
  };

  const handleSaveRename = async () => {
    const targetWsId = workspaceIdRef.current;
    if (!renameTarget || !targetWsId || actionSaving) return;
    setActionSaving(true);
    try {
      const trimmed = renameValue.trim();
      if (renameTarget.kind === "social") {
        await connectionsApi.updateInWorkspace(
          identity,
          targetWsId,
          renameTarget.conn.connectionId,
          { alias: trimmed || null },
        );
        if (workspaceIdRef.current !== targetWsId) return;
        setRenameTarget(null);
        onToast(trimmed ? `备注已更新为「${trimmed}」` : "已清空账号备注");
        await refreshSocial(targetWsId);
      } else {
        await adsApi.updateInWorkspace(
          identity,
          targetWsId,
          renameTarget.acc.platform,
          renameTarget.acc.id,
          { alias: trimmed || null },
        );
        if (workspaceIdRef.current !== targetWsId) return;
        setRenameTarget(null);
        onToast(trimmed ? `备注已更新为「${trimmed}」` : "已清空账户备注");
        await refreshAds(targetWsId);
      }
    } catch (err) {
      if (workspaceIdRef.current === targetWsId) {
        onToast(err instanceof ApiError ? err.message : "保存备注失败，稍后再试");
      }
    } finally {
      setActionSaving(false);
    }
  };

  const handleSelectTimezone = async (tz: string | null) => {
    const targetWsId = workspaceIdRef.current;
    if (!tzTarget || !targetWsId || actionSaving) return;
    setActionSaving(true);
    try {
      await connectionsApi.updateInWorkspace(identity, targetWsId, tzTarget.connectionId, {
        timezone: tz,
      });
      if (workspaceIdRef.current !== targetWsId) return;
      setTzTarget(null);
      onToast(tz ? `时区已设为 ${timezoneLabel(tz)}` : "已清空时区设置");
      await refreshSocial(targetWsId);
    } catch (err) {
      if (workspaceIdRef.current === targetWsId) {
        onToast(err instanceof ApiError ? err.message : "保存时区失败，稍后再试");
      }
    } finally {
      setActionSaving(false);
    }
  };

  const handleTransfer = async () => {
    const targetWsId = workspaceIdRef.current;
    if (!transferTarget || !targetWsId || !transferDestId || actionSaving) return;
    setActionSaving(true);
    try {
      if (transferTarget.kind === "social") {
        await connectionsApi.transferWorkspace(
          identity,
          targetWsId,
          transferTarget.conn.connectionId,
          { targetWorkspaceId: transferDestId, mode: transferMode },
        );
        if (workspaceIdRef.current !== targetWsId) return;
        const destName = workspaces.find((w) => w.id === transferDestId)?.name ?? "目标空间";
        setTransferTarget(null);
        onToast(transferMode === "move" ? `已移动到「${destName}」` : `已添加到「${destName}」`);
        await refreshSocial(targetWsId);
      } else {
        await adsApi.transferWorkspace(
          identity,
          targetWsId,
          transferTarget.acc.platform,
          transferTarget.acc.id,
          { targetWorkspaceId: transferDestId, mode: transferMode },
        );
        if (workspaceIdRef.current !== targetWsId) return;
        const destName = workspaces.find((w) => w.id === transferDestId)?.name ?? "目标空间";
        setTransferTarget(null);
        onToast(transferMode === "move" ? `已移动到「${destName}」` : `已添加到「${destName}」`);
        await refreshAds(targetWsId);
      }
    } catch (err) {
      if (workspaceIdRef.current === targetWsId) {
        onToast(err instanceof ApiError ? err.message : "操作失败，稍后再试");
      }
    } finally {
      setActionSaving(false);
    }
  };

  const handleCopyText = async (text: string, label: string) => {
    setOpenMenuId(null);
    try {
      await navigator.clipboard.writeText(text);
      onToast(`已复制${label}`);
    } catch {
      onToast("复制失败，请检查浏览器剪贴板权限");
    }
  };

  const startConnect = async (kind: "social" | "ads", platform: string) => {
    if (linkingRef.current || linkingKey) return;
    const isDesktop = Boolean(window.lumiDesktop);
    // 浏览器模式下同步开空白弹窗，桌面端改走系统浏览器授权
    const popup = isDesktop
      ? null
      : window.open(
          "about:blank",
          kind === "ads" ? "lumi_ads_link" : "lumi_social_link",
          "width=560,height=720,left=200,top=100,resizable=yes,scrollbars=yes",
        );
    if (!isDesktop && !popup) {
      onToast("浏览器拦截了弹窗，请允许本站弹出窗口后再试");
      return;
    }

    const startWsId = workspaceIdRef.current;
    const prevPoolIds = new Set(pool.map((c) => c.connectionId));
    setAddOpen(false);
    closePicker();
    setAdPickerPlatform(null);
    linkingRef.current = true;
    const key = `${kind}:${platform}`;
    setLinkingKey(key);
    let settled = false;
    let inFlight = false;
    let consecutiveErrors = 0;
    let pollTimer: ReturnType<typeof setInterval> | null = null;
    let onMessage: ((ev: MessageEvent) => void) | null = null;

    const cleanup = () => {
      if (pollTimer) clearInterval(pollTimer);
      pollTimer = null;
      if (onMessage) window.removeEventListener("message", onMessage);
      onMessage = null;
      linkingRef.current = false;
      cleanupRef.current = null;
    };

    const finish = async (ok: boolean, errCode: string | null, connectionIds: string[] = []) => {
      if (settled) return;
      settled = true;
      cleanup();
      setLinkingKey(null);
      if (!ok) {
        onToast(errorText(errCode));
        return;
      }

      if (kind === "ads") {
        const adPlatform = platform.toLowerCase() as AdPlatform;
        const refreshedAds = await refreshAds();
        const targetWsId = workspaceIdRef.current;
        if (targetWsId && targetWsId === startWsId && refreshedAds) {
          const inPool = refreshedAds.pool.filter((a) => a.platform === adPlatform);
          if (inPool.length > 0) {
            onToast(
              `${platformLabel(adPlatform)} 授权完成，请选择要添加到「${wsLabel}」的广告账户`,
            );
            openAdPicker(adPlatform, refreshedAds);
            return;
          }
        }
        onToast(`${platformLabel(platform)} 广告已连上`);
        return;
      }

      const normPlatform = platform.toLowerCase();
      const refreshed = await refreshSocial();
      const targetWsId = workspaceIdRef.current;

      // 多账号平台(如 Facebook)或本次 OAuth 返回多个账号 → 弹出选择器让用户选要挂到当前空间的账号
      const isMulti = MULTI_ACCOUNT_PLATFORMS.has(normPlatform) || connectionIds.length > 1;
      if (targetWsId && targetWsId === startWsId && isMulti) {
        const latestPool = refreshed?.pool ?? [];
        const latestConns = refreshed?.connections ?? [];
        const platformPool = latestPool.filter((c) => c.platform.toLowerCase() === normPlatform);
        if (platformPool.length > 0) {
          onToast(`${platformLabel(platform)} 授权完成，请选择要添加到「${wsLabel}」的账号`);
          openPicker(normPlatform, latestConns, latestPool);
          return;
        }
      }

      // 单账号平台(如 TikTok):直接绑定到发起授权的那个空间,无需再弹选择框
      if (!isMulti && startWsId) {
        let toBind = connectionIds;
        if (toBind.length === 0 && refreshed) {
          const inPlatform = refreshed.pool.filter(
            (c) => c.platform.toLowerCase() === normPlatform,
          );
          const newlyAdded = inPlatform.filter((c) => !prevPoolIds.has(c.connectionId));
          if (newlyAdded.length > 0) {
            toBind = newlyAdded.map((c) => c.connectionId);
          } else if (inPlatform.length === 1 && inPlatform[0]) {
            toBind = [inPlatform[0].connectionId];
          }
        }
        if (toBind.length > 0) {
          try {
            await connectionsApi.bindToWorkspace(identity, startWsId, toBind);
            if (workspaceIdRef.current === startWsId) {
              setRecentIds(new Set(toBind));
              await refreshSocial();
            }
          } catch (err) {
            if (workspaceIdRef.current === startWsId) {
              onToast(err instanceof ApiError ? err.message : "账号已授权，但添加到当前空间失败");
            }
            return;
          }
        }
      }
      onToast(`${platformLabel(platform)} 已连上`);
    };

    cleanupRef.current = () => {
      settled = true;
      cleanup();
      setLinkingKey(null);
      try {
        if (popup && !popup.closed) popup.close();
      } catch {
        /* 跨域窗口关闭忽略 */
      }
    };

    try {
      const started =
        kind === "ads"
          ? await adsApi.startLink(identity, platform as AdPlatform)
          : await connectionsApi.startLink(identity, platform);
      if (settled) {
        try {
          if (popup && !popup.closed) popup.close();
        } catch {
          /* 忽略 */
        }
        return;
      }
      const parsedUrl = new URL(started.url);
      if (parsedUrl.protocol !== "https:" && parsedUrl.protocol !== "http:") {
        throw new Error("授权地址协议不对");
      }
      const expectedOrigin = parsedUrl.origin;
      const expectedMsgType = kind === "ads" ? "lumipath:ads-link" : "lumipath:social-link";
      const expiresAtMs = Date.parse(started.expiresAt);
      if (isDesktop && window.lumiDesktop) {
        await window.lumiDesktop.openExternal(parsedUrl.toString());
      } else if (popup) {
        popup.location.href = parsedUrl.toString();
      }

      onMessage = (ev: MessageEvent) => {
        if (settled || ev.origin !== expectedOrigin) return;
        const data = ev.data as {
          type?: unknown;
          linkId?: unknown;
          ok?: unknown;
          error?: unknown;
          connectionIds?: unknown;
        } | null;
        if (data?.type !== expectedMsgType || data.linkId !== started.linkId) {
          return;
        }
        const errCode = typeof data.error === "string" && data.error ? data.error : null;
        const ids = Array.isArray(data.connectionIds)
          ? data.connectionIds.filter((x): x is string => typeof x === "string")
          : [];
        void finish(Boolean(data.ok), errCode, ids);
      };
      window.addEventListener("message", onMessage);

      const checkOnce = async (closedByUser: boolean) => {
        if (settled || inFlight) return;
        if (Number.isFinite(expiresAtMs) && Date.now() > expiresAtMs + 5_000) {
          await finish(false, "expired");
          return;
        }
        inFlight = true;
        try {
          const st =
            kind === "ads"
              ? await adsApi.linkStatus(identity, started.linkId)
              : await connectionsApi.linkStatus(identity, started.linkId);
          consecutiveErrors = 0;
          if (settled) return;
          if (st.status === "completed") {
            await finish(true, null, st.connectionIds ?? []);
            return;
          }
          if (st.status === "failed") {
            await finish(false, st.error);
            return;
          }
          if (closedByUser) {
            settled = true;
            cleanup();
            setLinkingKey(null);
          }
        } catch {
          if (settled) return;
          consecutiveErrors += 1;
          if (closedByUser || consecutiveErrors >= 10) {
            settled = true;
            cleanup();
            setLinkingKey(null);
            if (!closedByUser) onToast("没读到授权进度，稍后点刷新查看");
          }
        } finally {
          inFlight = false;
        }
      };

      pollTimer = setInterval(() => {
        if (settled) return;
        void checkOnce(Boolean(popup?.closed));
      }, 2000);
    } catch (err) {
      if (settled) return;
      settled = true;
      cleanup();
      setLinkingKey(null);
      try {
        if (popup && !popup.closed) popup.close();
      } catch {
        /* 忽略 */
      }
      onToast(err instanceof ApiError ? err.message : "没能发起连接，稍后再试");
    }
  };

  // 租户池中按平台分组计数
  const poolByPlatform = useMemo(() => {
    const map = new Map<string, SocialConnection[]>();
    for (const c of pool) {
      const k = c.platform.toLowerCase();
      const arr = map.get(k);
      if (arr) arr.push(c);
      else map.set(k, [c]);
    }
    return map;
  }, [pool]);

  const pickerCandidates = useMemo(() => {
    const list = pickerPlatform ? (poolByPlatform.get(pickerPlatform) ?? []) : [];
    return [...list].sort((a, b) => {
      const aInactive = isConnectionActive(a) ? 0 : 1;
      const bInactive = isConnectionActive(b) ? 0 : 1;
      return aInactive - bInactive;
    });
  }, [pickerPlatform, poolByPlatform]);

  const filteredPickerCandidates = useMemo(() => {
    const q = pickerQuery.trim().toLowerCase();
    if (!q) return pickerCandidates;
    return pickerCandidates.filter((c) => {
      const name = connectionName(c).toLowerCase();
      const handle = (connectionHandle(c) ?? "").toLowerCase();
      const id = c.connectionId.toLowerCase();
      return name.includes(q) || handle.includes(q) || id.includes(q);
    });
  }, [pickerCandidates, pickerQuery]);

  const handleChangeLanguage = async (conn: SocialConnection, nextLang: string) => {
    if (!workspaceId) return;
    const normalized = nextLang.trim() || null;
    const prevLang = conn.language ?? null;
    if (normalized === prevLang) return;
    setConnections((list) =>
      list.map((c) => (c.connectionId === conn.connectionId ? { ...c, language: normalized } : c)),
    );
    try {
      await connectionsApi.updateInWorkspace(identity, workspaceId, conn.connectionId, {
        language: normalized,
      });
    } catch (err) {
      setConnections((list) =>
        list.map((c) => (c.connectionId === conn.connectionId ? { ...c, language: prevLang } : c)),
      );
      onToast(err instanceof ApiError ? err.message : "保存语言设置失败");
    }
  };

  // 社媒衍生数据
  const socialIssues = useMemo(
    () => connections.filter((c) => !isConnectionActive(c)),
    [connections],
  );

  const filterPlatforms = useMemo(() => {
    const set = new Set<string>();
    for (const c of connections) set.add(c.platform.toLowerCase());
    return [...set].sort((a, b) => platformRank(a) - platformRank(b));
  }, [connections]);

  useEffect(() => {
    if (pf && !filterPlatforms.includes(pf)) setPf("");
  }, [pf, filterPlatforms]);

  const otherWorkspaces = useMemo(
    () => workspaces.filter((w) => w.id !== workspaceId),
    [workspaces, workspaceId],
  );

  const filteredTimezones = useMemo(() => {
    const kw = tzQuery.trim().toLowerCase();
    if (!kw) return TIMEZONE_OPTIONS;
    return TIMEZONE_OPTIONS.filter((o) =>
      `${o.label} ${o.id} ${o.region}`.toLowerCase().includes(kw),
    );
  }, [tzQuery]);

  const filteredSocial = useMemo(() => {
    const keyword = q.trim().toLowerCase();
    return connections.filter((c) => {
      const key = c.platform.toLowerCase();
      if (pf && key !== pf) return false;
      if (keyword) {
        const text =
          `${c.alias ?? ""} ${c.language ?? ""} ${connectionName(c)} ${connectionHandle(c)} ${platformLabel(key)} ${key} ${timezoneLabel(c.timezone)} ${c.timezone ?? ""}`.toLowerCase();
        return text.includes(keyword);
      }
      return true;
    });
  }, [connections, pf, q]);

  /** 按平台分组并按原型顺序排列(TikTok → Instagram → YouTube → Facebook …),组内异常优先、再按粉丝数降序。 */
  const groupedSocial = useMemo(() => {
    const byPlatform = new Map<string, SocialConnection[]>();
    for (const conn of filteredSocial) {
      const key = conn.platform.toLowerCase();
      const arr = byPlatform.get(key);
      if (arr) arr.push(conn);
      else byPlatform.set(key, [conn]);
    }
    return [...byPlatform.entries()]
      .sort(([a], [b]) => platformRank(a) - platformRank(b))
      .map(([platform, items]) => ({
        platform,
        label: platformLabel(platform),
        items: [...items].sort((a, b) => {
          const issueDiff = Number(!isConnectionActive(b)) - Number(!isConnectionActive(a));
          if (issueDiff !== 0) return issueDiff;
          const disabledDiff = Number(Boolean(b.disabled)) - Number(Boolean(a.disabled));
          if (disabledDiff !== 0) return disabledDiff;
          const fa = profilesById[a.connectionId]?.followers ?? a.followers ?? -1;
          const fb = profilesById[b.connectionId]?.followers ?? b.followers ?? -1;
          if (fa !== fb) return fb - fa;
          const recentDiff =
            Number(recentIds.has(b.connectionId)) - Number(recentIds.has(a.connectionId));
          if (recentDiff !== 0) return recentDiff;
          return connectionName(a).localeCompare(connectionName(b));
        }),
      }));
  }, [filteredSocial, profilesById, recentIds]);

  // 广告衍生数据
  const adPlatformStatuses = useMemo<AdPlatformStatus[]>(() => {
    if (!adsData) return [];
    return [adsData.platforms.meta, adsData.platforms.tiktok];
  }, [adsData]);

  const adAccounts = adsData?.accounts ?? [];
  const adReauthPlatforms = useMemo(
    () => adPlatformStatuses.filter((p) => p.status === "reauth_required"),
    [adPlatformStatuses],
  );
  const adErrorPlatforms = useMemo(
    () => adPlatformStatuses.filter((p) => p.status === "error"),
    [adPlatformStatuses],
  );
  const adConnectedPlatforms = useMemo(
    () => adPlatformStatuses.filter((p) => p.status === "connected"),
    [adPlatformStatuses],
  );

  const activeLoading = tab === "social" ? socialLoading : tab === "ads" ? adsLoading : false;
  const linkingLabel = linkingKey ? platformLabel(linkingKey.split(":")[1] ?? "") : "";
  const canOpenAdd = canLink && (tab === "ads" || tab === "chat" ? true : platforms.length > 0);
  const isWinOverlay =
    typeof window !== "undefined" &&
    (window as { lumiDesktop?: { platform?: string } }).lumiDesktop?.platform === "win32";

  return (
    <div className="h-full overflow-y-auto px-7 py-5 [scrollbar-gutter:stable]">
      <div className="mx-auto flex w-full max-w-[1280px] flex-col gap-4">
        {/* 顶部一行：标题 + 下划线 Tab + 搜索与操作（Windows 留出右上角窗口按钮边距） */}
        <div
          className={`flex min-h-11 flex-wrap items-stretch justify-between gap-3 border-b border-border/80 ${
            isWinOverlay ? "pr-[148px]" : ""
          }`}
        >
          <div className="flex flex-wrap items-stretch gap-4">
            <h1 className="flex items-center pt-0.5 pb-2.5 text-[20px] font-semibold tracking-tight text-foreground">
              账号
            </h1>
            <span className="mb-1.5 h-4 w-px self-center bg-border" aria-hidden />
            <div className="flex items-stretch gap-5">
              <button
                type="button"
                aria-pressed={tab === "social"}
                onClick={() => setTab("social")}
                className={`relative inline-flex cursor-pointer items-center gap-1.5 px-0.5 pt-1 pb-2.5 text-[14px] transition-colors ${
                  tab === "social"
                    ? "font-semibold text-foreground after:absolute after:inset-x-0 after:-bottom-px after:h-[2px] after:rounded-full after:bg-foreground"
                    : "font-medium text-muted-foreground hover:text-foreground"
                }`}
              >
                社媒账号
                <span className="text-xs font-normal tabular-nums text-muted-foreground/80">
                  {connections.length}
                </span>
                {socialIssues.length > 0 && <Badge variant="err">{socialIssues.length}</Badge>}
              </button>
              <button
                type="button"
                aria-pressed={tab === "ads"}
                onClick={() => setTab("ads")}
                className={`relative inline-flex cursor-pointer items-center gap-1.5 px-0.5 pt-1 pb-2.5 text-[14px] transition-colors ${
                  tab === "ads"
                    ? "font-semibold text-foreground after:absolute after:inset-x-0 after:-bottom-px after:h-[2px] after:rounded-full after:bg-foreground"
                    : "font-medium text-muted-foreground hover:text-foreground"
                }`}
              >
                广告账户
                <span className="text-xs font-normal tabular-nums text-muted-foreground/80">
                  {adAccounts.length}
                </span>
                {adReauthPlatforms.length > 0 && (
                  <Badge variant="err">{adReauthPlatforms.length}</Badge>
                )}
              </button>
              <button
                type="button"
                aria-pressed={tab === "chat"}
                data-testid="accounts-tab-chat"
                onClick={() => setTab("chat")}
                className={`relative inline-flex cursor-pointer items-center gap-1.5 px-0.5 pt-1 pb-2.5 text-[14px] transition-colors ${
                  tab === "chat"
                    ? "font-semibold text-foreground after:absolute after:inset-x-0 after:-bottom-px after:h-[2px] after:rounded-full after:bg-foreground"
                    : "font-medium text-muted-foreground hover:text-foreground"
                }`}
              >
                私信渠道
                <span className="text-xs font-normal tabular-nums text-muted-foreground/80">
                  {chatCount}
                </span>
              </button>
            </div>
          </div>

          <div className="flex items-center gap-2 pb-2">
            {tab === "social" && !socialError && connections.length > 0 && (
              <div className="relative w-52">
                <Search className="pointer-events-none absolute left-2.5 top-2.5 size-3.5 text-muted-foreground" />
                <Input
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  aria-label="搜索账号或备注"
                  placeholder="搜索账号或备注…"
                  className="h-8 pl-8 text-xs"
                />
              </div>
            )}
            <Button
              variant="outline"
              size="sm"
              className="h-8 px-2.5"
              title="刷新列表"
              aria-label="刷新列表"
              onClick={() => {
                if (tab === "social") {
                  void Promise.all([refreshSocial(), refreshPersonas()]);
                } else if (tab === "ads") {
                  void refreshAds();
                } else {
                  setChatRefreshNonce((n) => n + 1);
                }
              }}
              disabled={activeLoading}
            >
              <RefreshCw className={`size-3.5 ${activeLoading ? "animate-spin" : ""}`} />
            </Button>
            {canOpenAdd && (
              <Button
                size="sm"
                className="h-8"
                disabled={linkingKey !== null}
                onClick={() => {
                  if (tab === "chat") setChatAddOpen(true);
                  else setAddOpen(true);
                }}
              >
                {linkingKey ? (
                  <>
                    <Loader2 className="size-3.5 animate-spin" />
                    正在连接 {linkingLabel}…
                  </>
                ) : (
                  <>
                    <Plus className="size-4" />
                    {tab === "ads" ? "连接广告账户" : tab === "chat" ? "加私信渠道" : "连接新账号"}
                  </>
                )}
              </Button>
            )}
            {linkingKey && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8 text-xs"
                onClick={() => cleanupRef.current?.()}
              >
                取消等待
              </Button>
            )}
          </div>
        </div>

        {tab === "chat" ? (
          <PrivateChannelsPane
            key={`${workspaceId ?? "none"}:${chatRefreshNonce}`}
            identity={identity}
            workspaceId={workspaceId}
            wsLabel={wsLabel}
            canEdit={canLink}
            externalAddOpen={chatAddOpen}
            onExternalAddOpenChange={setChatAddOpen}
            onToast={onToast}
            onCountChange={setChatCount}
          />
        ) : tab === "social" ? (
          <>
            {/* Social issue banner */}
            {!socialError && socialIssues.length > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--status-err-fg)]/25 bg-[var(--status-err-bg)] px-4 py-2.5 text-xs text-[var(--status-err-fg)]">
                <div className="flex items-center gap-2">
                  <AlertTriangle className="size-4 shrink-0" />
                  <span>
                    当前有 <b>{socialIssues.length}</b> 个账号授权失效（
                    {socialIssues
                      .map((c) => `${connectionHandle(c) || connectionName(c)}`)
                      .join("、")}
                    ），已置顶显示，重新授权后即可恢复。
                  </span>
                </div>
              </div>
            )}

            {/* 平台快速筛选（多平台时显示） */}
            {!socialError && filterPlatforms.length > 1 && (
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  aria-pressed={!pf}
                  onClick={() => setPf("")}
                  className={`rounded-full px-3 py-1 text-xs font-medium cursor-pointer transition-colors ${
                    !pf
                      ? "bg-primary text-primary-foreground"
                      : "bg-card text-muted-foreground hover:text-foreground"
                  }`}
                >
                  全部 ({connections.length})
                </button>
                {filterPlatforms.map((p) => (
                  <button
                    key={p}
                    type="button"
                    aria-pressed={pf === p}
                    onClick={() => setPf(pf === p ? "" : p)}
                    className={`rounded-full px-3 py-1 text-xs font-medium cursor-pointer transition-colors ${
                      pf === p
                        ? "bg-primary text-primary-foreground"
                        : "bg-card text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {platformLabel(p)}
                  </button>
                ))}
              </div>
            )}

            {/* 按平台分组的独立圆角卡片（对齐最新原型 AccountsView） */}
            {socialError ? (
              <div className="rounded-xl border border-[var(--status-err-fg)]/25 bg-[var(--status-err-bg)] px-4 py-3 text-sm text-[var(--status-err-fg)]">
                {socialError}
              </div>
            ) : socialLoading && connections.length === 0 ? (
              <div className="flex items-center justify-center gap-2 rounded-xl border border-border/80 bg-card py-14 text-sm text-muted-foreground">
                <Loader2 className="size-4 animate-spin" />
                正在加载账号…
              </div>
            ) : connections.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-border/80 bg-card px-6 py-14 text-center">
                <p className="text-sm font-medium text-foreground">
                  「{wsLabel}」还没有添加社媒账号
                </p>
                <p className="text-xs text-muted-foreground">
                  {canLink && platforms.length > 0
                    ? "点击下方按钮选择平台连接账号；已授权的平台可直接勾选添加。"
                    : "当前空间还没有已连接的社媒账号。"}
                </p>
                {canLink && platforms.length > 0 && (
                  <Button
                    size="sm"
                    className="mt-1"
                    disabled={linkingKey !== null}
                    onClick={() => setAddOpen(true)}
                  >
                    <Plus className="size-4" /> 连接新账号
                  </Button>
                )}
              </div>
            ) : filteredSocial.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-border/80 bg-card px-6 py-12 text-center">
                <p className="text-sm text-muted-foreground">没有匹配的账号</p>
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => {
                    setPf("");
                    setQ("");
                  }}
                >
                  清空筛选
                </Button>
              </div>
            ) : (
              <div className="space-y-3.5">
                {groupedSocial.map((group) => (
                  <section
                    key={group.platform}
                    className="overflow-hidden rounded-xl border border-border/80 bg-card"
                  >
                    <div className="flex items-center justify-between border-b border-border/60 bg-muted/35 px-5 py-2.5">
                      <span className="inline-flex items-center gap-2.5 text-[13.5px] font-semibold text-foreground">
                        <PlatformIcon platform={group.platform} className="size-6" />
                        {group.label}
                        <span className="text-xs font-normal text-muted-foreground">
                          {group.items.length} 个
                        </span>
                      </span>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full table-fixed text-left text-[13px]">
                        <colgroup>
                          <col className="w-[22%]" />
                          <col className="w-[16%]" />
                          <col className="w-[12%]" />
                          <col className="w-[12%]" />
                          <col />
                          <col className="w-[116px]" />
                        </colgroup>
                        <thead className="border-b border-border/50 text-[11.5px] text-muted-foreground">
                          <tr>
                            <th className="py-2 pl-5 pr-4 font-medium">账号</th>
                            <th className="px-4 py-2 font-medium">备注</th>
                            <th className="px-4 py-2 font-medium">粉丝</th>
                            <th className="px-4 py-2 font-medium">状态</th>
                            <th className="px-4 py-2 font-medium">人设文档</th>
                            <th className="py-2 pl-4 pr-5 text-right font-medium">操作</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-border/50">
                          {group.items.map((conn) => {
                            const key = group.platform;
                            const rawName = connectionName(conn);
                            const handle = connectionHandle(conn);
                            const displayPrimary = handle && !conn.displayName ? handle : rawName;
                            const active = isConnectionActive(conn);
                            const disabled = Boolean(conn.disabled);
                            const isRecent = recentIds.has(conn.connectionId);
                            const canReauth = canLink && !active && platforms.includes(key);
                            const reauthBusy = linkingKey === `social:${key}`;
                            const profileHref = safeHttpUrl(conn.profileUrl);
                            const followers =
                              profilesById[conn.connectionId]?.followers ?? conn.followers ?? null;
                            const rowBusy = busyConnId === conn.connectionId;
                            const hasMenuActions =
                              Boolean(profileHref) || (canLink && Boolean(workspaceId));
                            const personaDoc = findAccountPersonaDoc(conn, personaDocs);

                            return (
                              <tr
                                key={conn.connectionId}
                                className={
                                  disabled
                                    ? "group bg-muted/20 opacity-65 transition-colors hover:opacity-95"
                                    : !active
                                      ? "group bg-[var(--status-err-bg)]/20 transition-colors hover:bg-[var(--status-err-bg)]/35"
                                      : isRecent
                                        ? "group bg-primary/5 transition-colors hover:bg-primary/10"
                                        : "group transition-colors hover:bg-muted/30"
                                }
                              >
                                <td className="py-3 pl-5 pr-4 font-medium text-foreground">
                                  <div className="flex min-w-0 items-center gap-2.5">
                                    <AccountAvatar
                                      src={conn.avatarUrl}
                                      alt={displayPrimary}
                                      fallbackText={
                                        Array.from(displayPrimary.replace(/^@/, ""))
                                          .slice(0, 2)
                                          .join("")
                                          .toUpperCase() || "?"
                                      }
                                      imgClassName="size-7 shrink-0 rounded-full border border-border object-cover"
                                      fallbackClassName="inline-flex size-7 shrink-0 items-center justify-center rounded-full bg-muted text-[11px] font-semibold tracking-tight text-foreground ring-1 ring-border"
                                    />
                                    <div className="min-w-0">
                                      <div className="flex items-center gap-1.5">
                                        <span className="truncate">{displayPrimary}</span>
                                        {isRecent && <Badge variant="lumi">刚刚连接</Badge>}
                                      </div>
                                      {handle &&
                                        handle.replace(/^@/, "") !==
                                          displayPrimary.replace(/^@/, "") && (
                                          <div className="truncate text-[11px] font-normal text-muted-foreground">
                                            {handle}
                                          </div>
                                        )}
                                    </div>
                                  </div>
                                </td>

                                <td className="px-4 py-3 text-xs">
                                  {canLink && workspaceId ? (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setRenameValue(conn.alias ?? "");
                                        setRenameTarget({ kind: "social", conn });
                                      }}
                                      className={`max-w-full truncate text-left text-xs hover:underline cursor-pointer ${
                                        conn.alias ? "text-foreground" : "text-muted-foreground/60"
                                      }`}
                                    >
                                      {conn.alias || "＋ 添加备注"}
                                    </button>
                                  ) : (
                                    <span className="text-muted-foreground">
                                      {conn.alias || "—"}
                                    </span>
                                  )}
                                </td>

                                <td className="px-4 py-3 font-mono tabular-nums text-muted-foreground">
                                  {followers !== null ? (
                                    followers.toLocaleString()
                                  ) : profilesLoading ? (
                                    <span className="text-xs text-muted-foreground/70">读取中</span>
                                  ) : (
                                    <span className="text-muted-foreground/60">—</span>
                                  )}
                                </td>

                                <td className="px-4 py-3">
                                  {!active ? (
                                    <Badge variant="err">授权过期</Badge>
                                  ) : disabled ? (
                                    <Badge variant="outline">已停用</Badge>
                                  ) : (
                                    <Badge variant="ok">正常</Badge>
                                  )}
                                </td>

                                <td className="px-4 py-3">
                                  {!canLink && !personaDoc ? (
                                    <span className="text-xs text-muted-foreground/60">未设置</span>
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={() => setPersonaTarget(conn)}
                                      title={personaDoc?.summary || "补充账号人设文档"}
                                      className={`-ml-2 inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 text-xs transition-colors ${
                                        personaDoc
                                          ? "text-muted-foreground hover:bg-muted hover:text-foreground"
                                          : "border border-dashed border-border text-muted-foreground/80 hover:border-foreground/30 hover:text-foreground"
                                      }`}
                                    >
                                      <FileText className="size-3.5 shrink-0" />
                                      <span className="truncate">
                                        {personaDoc
                                          ? personaDoc.summary || personaDoc.title
                                          : "补充人设"}
                                      </span>
                                    </button>
                                  )}
                                </td>

                                <td className="py-3 pl-4 pr-5 text-right">
                                  <div className="inline-flex items-center justify-end gap-1.5">
                                    {canReauth ? (
                                      <Button
                                        size="xs"
                                        disabled={linkingKey !== null}
                                        onClick={() => void startConnect("social", key)}
                                      >
                                        {reauthBusy ? (
                                          <Loader2 className="size-3 animate-spin" />
                                        ) : (
                                          <RefreshCw className="size-3" />
                                        )}
                                        重新授权
                                      </Button>
                                    ) : canLink && active && disabled ? (
                                      <Button
                                        size="xs"
                                        variant="outline"
                                        disabled={rowBusy}
                                        onClick={() => void handleToggleDisabled(conn)}
                                      >
                                        启用
                                      </Button>
                                    ) : canLink && active ? (
                                      <button
                                        type="button"
                                        disabled={rowBusy}
                                        onClick={() => void handleToggleDisabled(conn)}
                                        className="cursor-pointer text-xs font-medium text-muted-foreground opacity-0 transition-all hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100"
                                      >
                                        暂停使用
                                      </button>
                                    ) : null}

                                    {hasMenuActions && (
                                      <Popover
                                        open={openMenuId === conn.connectionId}
                                        onOpenChange={(open) =>
                                          setOpenMenuId(open ? conn.connectionId : null)
                                        }
                                      >
                                        <PopoverTrigger asChild>
                                          <Button
                                            size="icon-xs"
                                            variant="ghost"
                                            aria-label="更多操作"
                                            disabled={rowBusy}
                                          >
                                            {rowBusy ? (
                                              <Loader2 className="size-3.5 animate-spin" />
                                            ) : (
                                              <MoreHorizontal className="size-4" />
                                            )}
                                          </Button>
                                        </PopoverTrigger>
                                        <PopoverContent align="end" className="w-52 p-1.5">
                                          <div className="flex flex-col gap-0.5 text-xs">
                                            {profileHref && (
                                              <a
                                                href={profileHref}
                                                target="_blank"
                                                rel="noopener noreferrer"
                                                onClick={() => setOpenMenuId(null)}
                                                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-foreground transition-colors hover:bg-muted"
                                              >
                                                <ExternalLink className="size-3.5 text-muted-foreground" />
                                                打开主页
                                              </a>
                                            )}
                                            {canLink && workspaceId && (
                                              <>
                                                <div className="flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5">
                                                  <span className="text-muted-foreground">
                                                    语言
                                                  </span>
                                                  <select
                                                    aria-label={`${displayPrimary} 语言`}
                                                    value={conn.language ?? ""}
                                                    onChange={(e) =>
                                                      void handleChangeLanguage(
                                                        conn,
                                                        e.target.value,
                                                      )
                                                    }
                                                    className="rounded border border-border bg-background px-1.5 py-0.5 text-xs text-foreground outline-none cursor-pointer"
                                                  >
                                                    <option value="">未设置</option>
                                                    {conn.language &&
                                                      !LANGUAGE_OPTIONS.includes(
                                                        conn.language as (typeof LANGUAGE_OPTIONS)[number],
                                                      ) && (
                                                        <option value={conn.language}>
                                                          {conn.language}
                                                        </option>
                                                      )}
                                                    {LANGUAGE_OPTIONS.map((lang) => (
                                                      <option key={lang} value={lang}>
                                                        {lang}
                                                      </option>
                                                    ))}
                                                  </select>
                                                </div>
                                                <button
                                                  type="button"
                                                  onClick={() => {
                                                    setOpenMenuId(null);
                                                    setTzQuery("");
                                                    setTzTarget(conn);
                                                  }}
                                                  className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-foreground transition-colors hover:bg-muted cursor-pointer"
                                                >
                                                  <span className="inline-flex items-center gap-2">
                                                    <Globe className="size-3.5 text-muted-foreground" />
                                                    对标地区
                                                  </span>
                                                  <span className="truncate text-[11px] text-muted-foreground">
                                                    {timezoneLabel(conn.timezone)}
                                                  </span>
                                                </button>
                                                <div className="my-1 h-px bg-border/60" />
                                                <button
                                                  type="button"
                                                  onClick={() => void handleToggleDisabled(conn)}
                                                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-foreground transition-colors hover:bg-muted cursor-pointer"
                                                >
                                                  {disabled ? (
                                                    <>
                                                      <Play className="size-3.5 text-muted-foreground" />
                                                      启用账号
                                                    </>
                                                  ) : (
                                                    <>
                                                      <Ban className="size-3.5 text-muted-foreground" />
                                                      暂停使用
                                                    </>
                                                  )}
                                                </button>
                                                {otherWorkspaces.length > 0 && (
                                                  <button
                                                    type="button"
                                                    onClick={() => {
                                                      setOpenMenuId(null);
                                                      setTransferDestId(
                                                        otherWorkspaces[0]?.id ?? "",
                                                      );
                                                      setTransferMode("copy");
                                                      setTransferTarget({ kind: "social", conn });
                                                    }}
                                                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-foreground transition-colors hover:bg-muted cursor-pointer"
                                                  >
                                                    <FolderInput className="size-3.5 text-muted-foreground" />
                                                    移动 / 添加到其他空间
                                                  </button>
                                                )}
                                                <div className="my-1 h-px bg-border/60" />
                                                <button
                                                  type="button"
                                                  onClick={() => void handleUnbind(conn)}
                                                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-destructive transition-colors hover:bg-destructive/10 cursor-pointer"
                                                >
                                                  <Trash2 className="size-3.5" />
                                                  移出当前空间
                                                </button>
                                              </>
                                            )}
                                          </div>
                                        </PopoverContent>
                                      </Popover>
                                    )}
                                  </div>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </section>
                ))}
              </div>
            )}
          </>
        ) : (
          <>
            {/* Ads reauth / error banners */}
            {!adsError && adReauthPlatforms.length > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--status-err-fg)]/25 bg-[var(--status-err-bg)] px-4 py-2.5 text-xs text-[var(--status-err-fg)]">
                <div className="flex items-center gap-2">
                  <AlertTriangle className="size-4 shrink-0" />
                  <span>
                    {adReauthPlatforms.map((p) => `${platformLabel(p.platform)} 广告`).join("、")}
                    授权已失效，重新授权后即可恢复读取。
                  </span>
                </div>
                {canLink && (
                  <div className="flex items-center gap-1.5">
                    {adReauthPlatforms.map((p) => (
                      <Button
                        key={p.platform}
                        size="xs"
                        variant="outline"
                        disabled={linkingKey !== null}
                        onClick={() => void startConnect("ads", p.platform)}
                      >
                        <RefreshCw className="size-3" />
                        重新授权 {platformLabel(p.platform)}
                      </Button>
                    ))}
                  </div>
                )}
              </div>
            )}

            {!adsError && adErrorPlatforms.length > 0 && (
              <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--status-warn-fg)]/25 bg-[var(--status-warn-bg)] px-4 py-2.5 text-xs text-[var(--status-warn-fg)]">
                <AlertTriangle className="size-4 shrink-0" />
                <span>
                  {adErrorPlatforms
                    .map((p) => p.error || `${platformLabel(p.platform)} 广告列表暂时读取失败`)
                    .join("；")}
                </span>
              </div>
            )}

            {/* Ads table card */}
            {adsError ? (
              <div className="rounded-xl border border-[var(--status-err-fg)]/25 bg-[var(--status-err-bg)] px-4 py-3 text-sm text-[var(--status-err-fg)]">
                {adsError}
              </div>
            ) : adsLoading && !adsData ? (
              <div className="flex items-center justify-center gap-2 rounded-xl border border-border/80 bg-card py-14 text-sm text-muted-foreground">
                <Loader2 className="size-4 animate-spin" />
                正在加载广告账户…
              </div>
            ) : adAccounts.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-border/80 bg-card px-6 py-14 text-center">
                <p className="text-sm font-medium text-foreground">
                  {(adsData?.pool.length ?? 0) > 0
                    ? `「${wsLabel}」还没有添加广告账户`
                    : adConnectedPlatforms.length > 0
                      ? "已连接广告平台，名下暂无可用广告账户"
                      : `「${wsLabel}」还没有已连接的广告账户`}
                </p>
                <p className="text-xs text-muted-foreground">
                  {(adsData?.pool.length ?? 0) > 0
                    ? `已授权 ${adsData?.pool.length} 个广告账户，点下方按钮即可勾选添加到「${wsLabel}」。`
                    : adConnectedPlatforms.length > 0
                      ? `已授权 ${adConnectedPlatforms.map((p) => platformLabel(p.platform)).join("、")}，但当前授权账号名下没有查到广告账户。`
                      : canLink
                        ? "连接 Meta 或 TikTok 广告平台后，可勾选要归属当前空间的广告账户。"
                        : "当前空间还没有已连接的广告账户。"}
                </p>
                {canLink && (
                  <Button
                    size="sm"
                    className="mt-1"
                    disabled={linkingKey !== null}
                    onClick={() => setAddOpen(true)}
                  >
                    <Plus className="size-4" /> 连接广告账户
                  </Button>
                )}
              </div>
            ) : (
              <div className="overflow-hidden rounded-xl border border-border/80 bg-card">
                <div className="overflow-x-auto">
                  <table className="w-full table-fixed text-left text-[13px]">
                    <colgroup>
                      <col className="w-[14%]" />
                      <col />
                      <col className="w-[22%]" />
                      <col className="w-[10%]" />
                      <col className="w-[12%]" />
                      <col className="w-[72px]" />
                    </colgroup>
                    <thead className="border-b border-border/60 bg-muted/35 text-[11.5px] text-muted-foreground">
                      <tr>
                        <th className="py-2.5 pr-3 pl-5 font-medium">平台</th>
                        <th className="px-3 py-2.5 font-medium">账户</th>
                        <th className="px-3 py-2.5 font-medium">商务主体</th>
                        <th className="px-3 py-2.5 font-medium">币种</th>
                        <th className="px-3 py-2.5 font-medium">状态</th>
                        <th className="py-2.5 pr-5 pl-3 text-right font-medium">操作</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border/50">
                      {adAccounts.map((acc) => {
                        const badge = acc.disabled
                          ? { variant: "warn" as const, text: "暂停投放" }
                          : adAccountBadge(acc);
                        const rowKey = `ads:${acc.platform}:${acc.id}`;
                        const rowBusy = busyConnId === rowKey;
                        const titleName = acc.alias || acc.name;
                        return (
                          <tr
                            key={rowKey}
                            className={
                              acc.disabled
                                ? "bg-[var(--status-warn-bg)]/25 hover:bg-[var(--status-warn-bg)]/40"
                                : "hover:bg-muted/30"
                            }
                          >
                            <td className="py-3 pr-3 pl-5">
                              <div className="inline-flex items-center gap-2">
                                <PlatformIcon platform={acc.platform} className="size-5" />
                                <span className="truncate font-medium text-foreground">
                                  {platformLabel(acc.platform)}
                                </span>
                              </div>
                            </td>
                            <td className="px-3 py-3">
                              <div className="min-w-0">
                                <div className="truncate font-medium text-foreground">
                                  {titleName}
                                </div>
                                <div className="truncate font-mono text-[11px] text-muted-foreground">
                                  {acc.alias ? `${acc.name} · ${acc.id}` : acc.id}
                                </div>
                              </div>
                            </td>
                            <td className="truncate px-3 py-3 text-muted-foreground">
                              {acc.businessName || acc.businessId || "—"}
                            </td>
                            <td className="px-3 py-3 font-mono text-muted-foreground">
                              {acc.currency || "—"}
                            </td>
                            <td className="px-3 py-3">
                              <Badge variant={badge.variant}>{badge.text}</Badge>
                            </td>
                            <td className="py-3 pr-5 pl-3 text-right">
                              <Popover
                                open={openMenuId === rowKey}
                                onOpenChange={(open) => setOpenMenuId(open ? rowKey : null)}
                              >
                                <PopoverTrigger asChild>
                                  <Button
                                    size="icon-xs"
                                    variant="ghost"
                                    aria-label="更多操作"
                                    disabled={rowBusy}
                                  >
                                    {rowBusy ? (
                                      <Loader2 className="size-3.5 animate-spin" />
                                    ) : (
                                      <MoreHorizontal className="size-4" />
                                    )}
                                  </Button>
                                </PopoverTrigger>
                                <PopoverContent align="end" className="w-48 p-1.5">
                                  <div className="flex flex-col gap-0.5 text-xs">
                                    <button
                                      type="button"
                                      onClick={() => void handleCopyText(acc.id, "账户 ID")}
                                      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-foreground transition-colors hover:bg-muted cursor-pointer"
                                    >
                                      <Copy className="size-3.5 text-muted-foreground" />
                                      复制账户 ID
                                    </button>
                                    {canLink && workspaceId && (
                                      <>
                                        <div className="my-1 h-px bg-border/60" />
                                        <button
                                          type="button"
                                          onClick={() => {
                                            setOpenMenuId(null);
                                            setRenameValue(acc.alias ?? "");
                                            setRenameTarget({ kind: "ads", acc });
                                          }}
                                          className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-foreground transition-colors hover:bg-muted cursor-pointer"
                                        >
                                          <Pencil className="size-3.5 text-muted-foreground" />
                                          修改备注
                                        </button>
                                        {otherWorkspaces.length > 0 && (
                                          <button
                                            type="button"
                                            onClick={() => {
                                              setOpenMenuId(null);
                                              setTransferDestId(otherWorkspaces[0]?.id ?? "");
                                              setTransferMode("copy");
                                              setTransferTarget({ kind: "ads", acc });
                                            }}
                                            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-foreground transition-colors hover:bg-muted cursor-pointer"
                                          >
                                            <FolderInput className="size-3.5 text-muted-foreground" />
                                            移动 / 添加到其他空间
                                          </button>
                                        )}
                                        <button
                                          type="button"
                                          onClick={() => void handleToggleAdDisabled(acc)}
                                          className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-foreground transition-colors hover:bg-muted cursor-pointer"
                                        >
                                          {acc.disabled ? (
                                            <>
                                              <Play className="size-3.5 text-muted-foreground" />
                                              恢复投放
                                            </>
                                          ) : (
                                            <>
                                              <Ban className="size-3.5 text-muted-foreground" />
                                              暂停投放
                                            </>
                                          )}
                                        </button>
                                        <div className="my-1 h-px bg-border/60" />
                                        <button
                                          type="button"
                                          onClick={() => void handleUnbindAd(acc)}
                                          className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-destructive transition-colors hover:bg-destructive/10 cursor-pointer"
                                        >
                                          <Trash2 className="size-3.5" />
                                          移出当前空间
                                        </button>
                                      </>
                                    )}
                                  </div>
                                </PopoverContent>
                              </Popover>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </>
        )}
      </div>

      {/* Add account dialog */}
      <Dialog open={addOpen} onOpenChange={setAddOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{tab === "ads" ? "连接广告账户" : "连接社媒账号"}</DialogTitle>
            <DialogDescription>
              {tab === "ads"
                ? `为「${wsLabel}」连接广告账户，已授权的平台可直接勾选`
                : `为「${wsLabel}」连接社媒账号，已授权的平台可直接选择`}
            </DialogDescription>
          </DialogHeader>

          <div className="max-h-[60vh] divide-y divide-border/60 overflow-y-auto rounded-xl border border-border/60">
            {tab === "ads"
              ? ADS_PLATFORMS.map((opt) => {
                  const busy = linkingKey === `ads:${opt.id}`;
                  const platStatus = adsData?.platforms[opt.id]?.status;
                  const poolCount = adsData?.pool.filter((a) => a.platform === opt.id).length ?? 0;
                  const canPickDirectly =
                    Boolean(workspaceId) && platStatus === "connected" && poolCount > 0;
                  return (
                    <div
                      key={opt.id}
                      className="flex items-center justify-between gap-3 px-3.5 py-2.5"
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <PlatformIcon platform={opt.id} className="size-6" />
                        <span className="truncate text-sm font-medium">{opt.label}</span>
                        {canPickDirectly ? (
                          <Badge variant="muted">已有 {poolCount} 个</Badge>
                        ) : platStatus === "connected" ? (
                          <Badge variant="ok">已授权</Badge>
                        ) : platStatus === "reauth_required" ? (
                          <Badge variant="err">已失效</Badge>
                        ) : null}
                      </div>
                      <Button
                        size="xs"
                        variant={canPickDirectly ? "default" : "outline"}
                        disabled={linkingKey !== null}
                        onClick={() => {
                          if (canPickDirectly) {
                            setAddOpen(false);
                            openAdPicker(opt.id);
                          } else {
                            void startConnect("ads", opt.id);
                          }
                        }}
                      >
                        {busy ? (
                          <Loader2 className="size-3 animate-spin" />
                        ) : canPickDirectly ? (
                          "选择账户"
                        ) : platStatus === "connected" || platStatus === "reauth_required" ? (
                          "重新授权"
                        ) : (
                          "去授权"
                        )}
                      </Button>
                    </div>
                  );
                })
              : platforms.map((p) => {
                  const key = p.toLowerCase();
                  const busy = linkingKey === `social:${p}`;
                  const existingCount = poolByPlatform.get(key)?.length ?? 0;
                  const canPickDirectly = Boolean(workspaceId) && existingCount > 0;
                  return (
                    <div key={p} className="flex items-center justify-between gap-3 px-3.5 py-2.5">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <PlatformIcon platform={p} className="size-6" />
                        <span className="truncate text-sm font-medium">{platformLabel(p)}</span>
                        {canPickDirectly && <Badge variant="muted">已有 {existingCount} 个</Badge>}
                      </div>
                      <Button
                        size="xs"
                        variant={canPickDirectly ? "default" : "outline"}
                        disabled={linkingKey !== null}
                        onClick={() => {
                          if (canPickDirectly) {
                            setAddOpen(false);
                            openPicker(key);
                          } else {
                            void startConnect("social", p);
                          }
                        }}
                      >
                        {busy ? (
                          <Loader2 className="size-3 animate-spin" />
                        ) : canPickDirectly ? (
                          "选择账号"
                        ) : (
                          "去授权"
                        )}
                      </Button>
                    </div>
                  );
                })}
          </div>
        </DialogContent>
      </Dialog>

      {/* Multi-account channel picker dialog */}
      <Dialog
        open={pickerPlatform !== null}
        onOpenChange={(open) => {
          if (!open && !pickerSaving) closePicker();
        }}
      >
        <DialogContent className="sm:max-w-xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              {pickerPlatform && <PlatformIcon platform={pickerPlatform} className="size-5" />}
              选择 {pickerPlatform ? platformLabel(pickerPlatform) : ""} 账号
            </DialogTitle>
            <DialogDescription>
              勾选要添加到「{wsLabel}」的账号（已选 {pickerSelected.size} /{" "}
              {pickerCandidates.length}）
            </DialogDescription>
          </DialogHeader>

          {pickerCandidates.length > 6 && (
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={pickerQuery}
                onChange={(e) => setPickerQuery(e.target.value)}
                aria-label="搜索已授权账号"
                placeholder="搜索账号名称或用户名"
                className="h-8 pl-8 text-xs"
              />
            </div>
          )}

          {pickerCandidates.length === 0 ? (
            <div className="py-10 text-center text-sm text-muted-foreground">
              还没有可用的 {pickerPlatform ? platformLabel(pickerPlatform) : ""} 账号，请先授权。
            </div>
          ) : filteredPickerCandidates.length === 0 ? (
            <div className="py-10 text-center text-sm text-muted-foreground">
              没有匹配「{pickerQuery.trim()}」的账号
            </div>
          ) : (
            <div className="grid max-h-[54vh] grid-cols-2 gap-3 overflow-y-auto p-1 sm:grid-cols-3">
              {filteredPickerCandidates.map((conn) => {
                const name = connectionName(conn);
                const handle = connectionHandle(conn);
                const checked = pickerSelected.has(conn.connectionId);
                const inactive = !isConnectionActive(conn);
                const showHandle =
                  Boolean(handle && conn.displayName) &&
                  handle.replace(/^@/, "") !== name.replace(/^@/, "");
                return (
                  <button
                    key={conn.connectionId}
                    type="button"
                    aria-pressed={checked}
                    onClick={() => togglePickerId(conn.connectionId)}
                    className={`relative flex flex-col items-center gap-2 rounded-xl border p-3 text-center transition-all cursor-pointer ${
                      checked
                        ? "border-primary bg-primary/5 ring-1 ring-primary"
                        : "border-border bg-card hover:border-foreground/30 hover:bg-muted/30"
                    }`}
                  >
                    <span
                      aria-hidden="true"
                      className={`absolute top-2 right-2 grid size-5 place-items-center rounded-full border transition-colors ${
                        checked
                          ? "border-primary bg-primary text-primary-foreground"
                          : "border-border bg-background text-transparent"
                      }`}
                    >
                      <Check className="size-3" />
                    </span>
                    <AccountAvatar
                      src={conn.avatarUrl}
                      alt={name}
                      fallbackText={(Array.from(name.replace(/^@/, ""))[0] ?? "?").toUpperCase()}
                      imgClassName="size-16 rounded-xl border border-border object-cover"
                      fallbackClassName="grid size-16 place-items-center rounded-xl bg-muted text-lg font-semibold text-muted-foreground"
                    />
                    <div className="w-full min-w-0">
                      <div className="truncate text-xs font-medium text-foreground">{name}</div>
                      {showHandle && (
                        <div className="truncate text-[11px] text-muted-foreground">{handle}</div>
                      )}
                      {inactive && (
                        <Badge variant="warn" className="mt-1">
                          需重新授权
                        </Badge>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          )}

          <DialogFooter className="items-center sm:justify-between">
            {pickerPlatform && (
              <Button
                size="sm"
                variant="outline"
                disabled={pickerSaving || linkingKey !== null}
                onClick={() => void startConnect("social", pickerPlatform)}
              >
                授权其他 {platformLabel(pickerPlatform)} 账号
              </Button>
            )}
            <div className="flex items-center gap-2">
              <Button size="sm" variant="ghost" disabled={pickerSaving} onClick={closePicker}>
                取消
              </Button>
              <Button
                size="sm"
                disabled={pickerSaving || !workspaceId}
                onClick={() => void savePicker()}
              >
                {pickerSaving && <Loader2 className="size-3.5 animate-spin" />}
                保存到「{wsLabel}」
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Rename / alias dialog */}
      <Dialog
        open={renameTarget !== null}
        onOpenChange={(open) => {
          if (!open && !actionSaving) setRenameTarget(null);
        }}
      >
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>修改账号备注</DialogTitle>
            <DialogDescription>
              仅在「{wsLabel}」内展示，不影响平台原名（留空可恢复原名）
            </DialogDescription>
          </DialogHeader>
          <Input
            value={renameValue}
            onChange={(e) => setRenameValue(e.target.value)}
            maxLength={60}
            placeholder={
              renameTarget
                ? renameTarget.kind === "social"
                  ? connectionName(renameTarget.conn)
                  : renameTarget.acc.name
                : "输入备注名…"
            }
            onKeyDown={(e) => {
              if (e.key === "Enter") void handleSaveRename();
            }}
          />
          <DialogFooter>
            <Button
              size="sm"
              variant="ghost"
              disabled={actionSaving}
              onClick={() => setRenameTarget(null)}
            >
              取消
            </Button>
            <Button size="sm" disabled={actionSaving} onClick={() => void handleSaveRename()}>
              {actionSaving && <Loader2 className="size-3.5 animate-spin" />}
              保存
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Timezone picker dialog */}
      <Dialog
        open={tzTarget !== null}
        onOpenChange={(open) => {
          if (!open && !actionSaving) setTzTarget(null);
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>设置受众时区</DialogTitle>
            <DialogDescription>
              为「{tzTarget ? tzTarget.alias || connectionName(tzTarget) : ""}」设置面向受众的时区
            </DialogDescription>
          </DialogHeader>
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-2.5 size-3.5 text-muted-foreground" />
            <Input
              value={tzQuery}
              onChange={(e) => setTzQuery(e.target.value)}
              aria-label="搜索时区"
              placeholder="搜索城市或时区…"
              className="h-8.5 pl-8 text-xs"
            />
          </div>
          <div className="max-h-64 divide-y divide-border/60 overflow-y-auto rounded-xl border border-border/60">
            {filteredTimezones.map((opt) => {
              const activeTz = tzTarget?.timezone === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  disabled={actionSaving}
                  onClick={() => void handleSelectTimezone(opt.id)}
                  className={`flex w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left text-xs transition-colors hover:bg-muted/50 cursor-pointer ${
                    activeTz ? "bg-primary/5 font-medium text-foreground" : "text-foreground"
                  }`}
                >
                  <div>
                    <div>{opt.label}</div>
                    <div className="font-mono text-[11px] text-muted-foreground">{opt.id}</div>
                  </div>
                  {activeTz && <Check className="size-4 text-primary" />}
                </button>
              );
            })}
            {filteredTimezones.length === 0 && (
              <div className="py-6 text-center text-xs text-muted-foreground">没有匹配的时区</div>
            )}
          </div>
          <DialogFooter className="sm:justify-between">
            {tzTarget?.timezone ? (
              <Button
                size="sm"
                variant="ghost"
                disabled={actionSaving}
                onClick={() => void handleSelectTimezone(null)}
              >
                清除时区
              </Button>
            ) : (
              <span />
            )}
            <Button
              size="sm"
              variant="outline"
              disabled={actionSaving}
              onClick={() => setTzTarget(null)}
            >
              关闭
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Transfer to another workspace dialog */}
      <Dialog
        open={transferTarget !== null}
        onOpenChange={(open) => {
          if (!open && !actionSaving) setTransferTarget(null);
        }}
      >
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>移动 / 添加到其他空间</DialogTitle>
            <DialogDescription>
              选择目标空间，可将「
              {transferTarget
                ? transferTarget.kind === "social"
                  ? transferTarget.conn.alias || connectionName(transferTarget.conn)
                  : transferTarget.acc.alias || transferTarget.acc.name
                : ""}
              」添加到目标空间或从当前空间移过去
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-3">
            <div className="inline-flex w-fit items-center gap-1 rounded-lg bg-muted/70 p-1 text-xs">
              <button
                type="button"
                aria-pressed={transferMode === "copy"}
                onClick={() => setTransferMode("copy")}
                className={`rounded-md px-2.5 py-1 font-medium cursor-pointer transition-colors ${
                  transferMode === "copy"
                    ? "bg-card text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                添加到目标空间
              </button>
              <button
                type="button"
                aria-pressed={transferMode === "move"}
                onClick={() => setTransferMode("move")}
                className={`rounded-md px-2.5 py-1 font-medium cursor-pointer transition-colors ${
                  transferMode === "move"
                    ? "bg-card text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                移动到目标空间
              </button>
            </div>
            <div className="max-h-52 divide-y divide-border/60 overflow-y-auto rounded-xl border border-border/60">
              {otherWorkspaces.map((ws) => {
                const selected = transferDestId === ws.id;
                return (
                  <button
                    key={ws.id}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => setTransferDestId(ws.id)}
                    className={`flex w-full items-center justify-between px-3.5 py-2.5 text-left text-xs transition-colors hover:bg-muted/50 cursor-pointer ${
                      selected ? "bg-primary/5 font-medium text-foreground" : "text-foreground"
                    }`}
                  >
                    <span className="truncate">{ws.name}</span>
                    {selected && <Check className="size-4 text-primary" />}
                  </button>
                );
              })}
            </div>
          </div>
          <DialogFooter>
            <Button
              size="sm"
              variant="ghost"
              disabled={actionSaving}
              onClick={() => setTransferTarget(null)}
            >
              取消
            </Button>
            <Button
              size="sm"
              disabled={actionSaving || !transferDestId}
              onClick={() => void handleTransfer()}
            >
              {actionSaving && <Loader2 className="size-3.5 animate-spin" />}
              {transferMode === "move" ? "确认移动" : "确认添加"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Multi-select Ad Accounts picker dialog */}
      <Dialog
        open={adPickerPlatform !== null}
        onOpenChange={(open) => {
          if (!open && !adPickerSaving) setAdPickerPlatform(null);
        }}
      >
        <DialogContent className="sm:max-w-xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              {adPickerPlatform && <PlatformIcon platform={adPickerPlatform} className="size-5" />}
              选择 {adPickerPlatform ? platformLabel(adPickerPlatform) : ""} 广告账户
            </DialogTitle>
            <DialogDescription>
              勾选要添加到「{wsLabel}」的广告账户（已选 {adPickerSelected.size} /{" "}
              {adPickerPlatform
                ? (adsData?.pool.filter((a) => a.platform === adPickerPlatform).length ?? 0)
                : 0}
              ）
            </DialogDescription>
          </DialogHeader>

          {(() => {
            const candidates = adPickerPlatform
              ? (adsData?.pool.filter((a) => a.platform === adPickerPlatform) ?? [])
              : [];
            if (candidates.length === 0) {
              return (
                <div className="py-10 text-center text-sm text-muted-foreground">
                  还没有可用的 {adPickerPlatform ? platformLabel(adPickerPlatform) : ""} 广告账户。
                </div>
              );
            }
            return (
              <div className="grid max-h-[54vh] grid-cols-1 gap-2.5 overflow-y-auto p-1 sm:grid-cols-2">
                {candidates.map((acc) => {
                  const blocked = acc.platform === "meta" && acc.isAdsMcpEnabled === false;
                  const checked = !blocked && adPickerSelected.has(acc.id);
                  return (
                    <button
                      key={`${acc.platform}:${acc.id}`}
                      type="button"
                      disabled={blocked}
                      aria-pressed={checked}
                      onClick={() => toggleAdPickerId(acc.id)}
                      className={`relative flex flex-col gap-1.5 rounded-xl border p-3 text-left transition-all ${
                        blocked
                          ? "cursor-not-allowed border-border/60 bg-muted/40 opacity-60"
                          : checked
                            ? "cursor-pointer border-primary bg-primary/5 ring-1 ring-primary"
                            : "cursor-pointer border-border bg-card hover:border-foreground/30 hover:bg-muted/30"
                      }`}
                    >
                      <span
                        aria-hidden="true"
                        className={`absolute top-2.5 right-2.5 grid size-5 place-items-center rounded-full border transition-colors ${
                          checked
                            ? "border-primary bg-primary text-primary-foreground"
                            : "border-border bg-background text-transparent"
                        }`}
                      >
                        <Check className="size-3" />
                      </span>
                      <div className="pr-6 text-xs font-medium text-foreground truncate">
                        {acc.name}
                      </div>
                      <div className="font-mono text-[11px] text-muted-foreground truncate">
                        {acc.id}
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                        {(acc.businessName || acc.businessId) && (
                          <span className="truncate">{acc.businessName || acc.businessId}</span>
                        )}
                        {acc.currency && <span className="font-mono">{acc.currency}</span>}
                        {blocked && <Badge variant="warn">暂不支持自动化</Badge>}
                      </div>
                    </button>
                  );
                })}
              </div>
            );
          })()}

          <DialogFooter className="items-center sm:justify-between">
            {adPickerPlatform && (
              <Button
                size="sm"
                variant="outline"
                disabled={adPickerSaving || linkingKey !== null}
                onClick={() => void startConnect("ads", adPickerPlatform)}
              >
                重新授权 {platformLabel(adPickerPlatform)}
              </Button>
            )}
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                variant="ghost"
                disabled={adPickerSaving}
                onClick={() => setAdPickerPlatform(null)}
              >
                取消
              </Button>
              <Button
                size="sm"
                disabled={adPickerSaving || !workspaceId}
                onClick={() => void saveAdPicker()}
              >
                {adPickerSaving && <Loader2 className="size-3.5 animate-spin" />}
                保存到「{wsLabel}」
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 账号人设原地编辑弹窗（支持文档提取，双向同步「资产库 · 知识库」） */}
      {workspaceId && (
        <AccountPersonaModal
          open={Boolean(personaTarget)}
          onOpenChange={(open) => {
            if (!open) setPersonaTarget(null);
          }}
          identity={identity}
          workspaceId={workspaceId}
          connection={personaTarget}
          existingDoc={personaTarget ? findAccountPersonaDoc(personaTarget, personaDocs) : null}
          platformLabel={personaTarget ? platformLabel(personaTarget.platform) : ""}
          canWrite={canLink}
          onSaved={() => void refreshPersonas(workspaceId)}
          onToast={onToast}
        />
      )}
    </div>
  );
}
