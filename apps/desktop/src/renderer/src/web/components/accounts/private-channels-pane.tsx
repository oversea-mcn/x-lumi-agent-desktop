import { Check, Copy, ExternalLink, Loader2, Plus } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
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
import {
  ApiError,
  type Caller,
  type PrivateBotItem,
  type PrivatePlatform,
  type PrivateWaDefaults,
  privateApi,
} from "@/lib/api";

const CHANNEL_CATALOG: Array<{
  id: PrivatePlatform;
  label: string;
  credHint: string;
  guide: string;
}> = [
  {
    id: "whatsapp",
    label: "WhatsApp",
    credHint: "阿里云 ChatApp Business 号码",
    guide:
      "走阿里云 ChatApp（Meta 官方 BSP）：填写阿里云 AccessKey、ChatApp 实例 ID 与发件号码，保存后把回调 URL 同步到阿里云控制台即可收发。",
  },
  {
    id: "telegram",
    label: "Telegram",
    credHint: "填机器人 Token",
    guide:
      "在 Telegram 搜索 @BotFather 发送 /newbot 创建机器人获取 Token；若需接入群聊，对 @BotFather 发 /setprivacy 选择 Disable。",
  },
  {
    id: "discord",
    label: "Discord",
    credHint: "填机器人 Token",
    guide:
      "前往 Discord Developer Portal → New Application → Bot 重置并复制 Token，同时开启同页的 MESSAGE CONTENT INTENT。",
  },
  {
    id: "whop",
    label: "Whop",
    credHint: "填 API Key 与坐席 ID",
    guide:
      "填写具备 support_chat:read 与 support_chat:message:create 权限的 Whop API Key、Company ID 及坐席 user_id。",
  },
];

export function PrivateChannelsPane({
  identity,
  workspaceId,
  wsLabel,
  canEdit,
  externalAddOpen,
  onExternalAddOpenChange,
  onToast,
  onCountChange,
}: {
  identity: Caller;
  workspaceId: string | null;
  wsLabel: string;
  canEdit: boolean;
  externalAddOpen?: boolean;
  onExternalAddOpenChange?: (open: boolean) => void;
  onToast: (msg: string) => void;
  onCountChange?: (count: number) => void;
}) {
  const [bots, setBots] = useState<PrivateBotItem[]>([]);
  const [waDefaults, setWaDefaults] = useState<PrivateWaDefaults>({ ak: false, instance: "" });
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [localAddOpen, setLocalAddOpen] = useState(false);
  const addOpen = externalAddOpen ?? localAddOpen;
  const setAddOpen = onExternalAddOpenChange ?? setLocalAddOpen;

  const [editingBot, setEditingBot] = useState<PrivateBotItem | null>(null);
  const [expandedWaId, setExpandedWaId] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!workspaceId) {
      setBots([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      // 先从本地数据库秒读渠道列表立即渲染,再后台异步刷新实时在线状态,避免外网抖动卡住页面
      const fastRes = await privateApi.listBots(identity, workspaceId, { probe: false });
      setBots(fastRes.bots);
      setWaDefaults(fastRes.waDefaults);
      onCountChange?.(fastRes.bots.length);
      setLoading(false);

      if (fastRes.bots.length > 0) {
        void privateApi
          .listBots(identity, workspaceId, { probe: true })
          .then((probedRes) => {
            setBots(probedRes.bots);
            setWaDefaults(probedRes.waDefaults);
            onCountChange?.(probedRes.bots.length);
          })
          .catch(() => {});
      }
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : "加载私信渠道失败");
      setLoading(false);
    }
  }, [identity, workspaceId, onToast, onCountChange]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleToggleEnabled = async (bot: PrivateBotItem) => {
    if (!workspaceId || busyId) return;
    setBusyId(bot.id);
    try {
      await privateApi.updateBot(identity, workspaceId, bot.id, { enabled: !bot.enabled });
      onToast(bot.enabled ? `已暂停「${bot.name}」` : `已启用「${bot.name}」`);
      await load();
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : "操作失败");
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (bot: PrivateBotItem) => {
    if (!workspaceId || busyId) return;
    if (!window.confirm(`确认移除私信渠道「${bot.name}」？移除后将停止接管该渠道的新消息。`)) {
      return;
    }
    setBusyId(bot.id);
    try {
      await privateApi.deleteBot(identity, workspaceId, bot.id);
      onToast(`已移除「${bot.name}」`);
      await load();
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : "移除失败");
    } finally {
      setBusyId(null);
    }
  };

  const handleSyncWaWebhook = async (bot: PrivateBotItem) => {
    if (!workspaceId || busyId) return;
    setBusyId(bot.id);
    try {
      const origin = typeof window !== "undefined" ? window.location.origin : "";
      const res = await privateApi.syncWhatsAppWebhook(identity, workspaceId, bot.id, origin);
      onToast(
        res.bot.waWebhookUrl
          ? "回调地址已自动写入阿里云 ChatApp"
          : res.bot.waWebhookError || "回调同步未成功",
      );
      await load();
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : "同步回调失败");
    } finally {
      setBusyId(null);
    }
  };

  if (loading && bots.length === 0) {
    return (
      <div className="flex items-center justify-center gap-2 rounded-xl border border-border/80 bg-card py-14 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" />
        正在加载私信渠道…
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {bots.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-border/80 bg-card px-6 py-14 text-center">
          <p className="text-sm font-medium text-foreground">「{wsLabel}」还没有接入私信渠道</p>
          <p className="max-w-md text-xs leading-relaxed text-muted-foreground">
            接上 WhatsApp、Telegram 或 Discord 后，客户私信会统一汇总到「工作台 → 私信」。
          </p>
          {canEdit && (
            <Button size="sm" className="mt-1" onClick={() => setAddOpen(true)}>
              <Plus className="size-4" /> 加私信渠道
            </Button>
          )}
        </div>
      ) : (
        <div className="overflow-hidden rounded-xl border border-border/80 bg-card">
          <div className="overflow-x-auto">
            <table className="w-full table-fixed text-left text-[13px]">
              <colgroup>
                <col className="w-[16%]" />
                <col className="w-[24%]" />
                <col className="w-[14%]" />
                <col className="w-[30%]" />
                <col className="w-[16%]" />
              </colgroup>
              <thead>
                <tr className="border-b border-border/70 bg-muted/30 text-xs font-medium text-muted-foreground">
                  <th className="px-4 py-2.5">渠道</th>
                  <th className="px-4 py-2.5">账号 / 机器人</th>
                  <th className="px-4 py-2.5">状态</th>
                  <th className="px-4 py-2.5">说明</th>
                  <th className="px-4 py-2.5 text-right">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {bots.map((bot) => {
                  const isWa = bot.platform === "whatsapp";
                  const callbackFullUrl =
                    typeof window !== "undefined"
                      ? `${window.location.origin}${bot.webhookPath}`
                      : bot.webhookPath;
                  const waExpanded = expandedWaId === bot.id;

                  return (
                    <tr key={bot.id} className="align-top transition-colors hover:bg-muted/25">
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2.5">
                          <PlatformIcon platform={bot.platform} className="size-6" />
                          <span className="font-medium text-foreground">
                            {CHANNEL_CATALOG.find((c) => c.id === bot.platform)?.label ??
                              bot.platform}
                          </span>
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="truncate font-medium text-foreground">{bot.name}</div>
                        <div className="mt-0.5 truncate text-xs text-muted-foreground">
                          {bot.username
                            ? bot.username.startsWith("+") || bot.username.includes("·")
                              ? bot.username
                              : `@${bot.username}`
                            : bot.waFrom
                              ? `+${bot.waFrom}`
                              : bot.maskedPreview || "已加密保存凭证"}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        {!bot.enabled ? (
                          <Badge variant="outline">已停用</Badge>
                        ) : !bot.configured ? (
                          <Badge variant="outline">未配置</Badge>
                        ) : bot.online ? (
                          <Badge variant="ok">已接上</Badge>
                        ) : bot.statusHint ? (
                          <Badge variant="warn">待检查</Badge>
                        ) : (
                          <Badge variant="outline">已保存</Badge>
                        )}
                      </td>
                      <td className="px-4 py-3 text-xs text-muted-foreground">
                        <div className="space-y-1.5">
                          {bot.statusHint ? (
                            <p className="text-[var(--status-warn-fg)]">{bot.statusHint}</p>
                          ) : bot.online ? (
                            <p>在线监听中，客户消息将进入工作台待授权队列</p>
                          ) : (
                            <p>凭证已加密托管</p>
                          )}

                          {bot.addUrl && (
                            <a
                              href={bot.addUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 text-primary hover:underline"
                            >
                              把机器人加进群 <ExternalLink className="size-3" />
                            </a>
                          )}

                          {isWa && (
                            <div className="space-y-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <span
                                  className={
                                    bot.waWebhookUrl
                                      ? "text-[var(--status-ok-fg)]"
                                      : "text-[var(--status-warn-fg)]"
                                  }
                                >
                                  {bot.waWebhookUrl
                                    ? "回调已写进阿里云"
                                    : bot.waWebhookError || "待配置上行回调"}
                                </span>
                                {canEdit && (
                                  <button
                                    type="button"
                                    onClick={() => void handleSyncWaWebhook(bot)}
                                    disabled={busyId === bot.id}
                                    className="cursor-pointer text-foreground/80 underline hover:text-foreground"
                                  >
                                    重试同步
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => setExpandedWaId(waExpanded ? null : bot.id)}
                                  className="cursor-pointer text-foreground/80 underline hover:text-foreground"
                                >
                                  {waExpanded ? "收起回调地址" : "回调地址"}
                                </button>
                              </div>
                              {waExpanded && (
                                <div className="mt-1 flex items-center gap-1.5 rounded-md border border-border/60 bg-muted/40 px-2 py-1">
                                  <code className="min-w-0 flex-1 truncate text-[11px] text-foreground">
                                    {bot.waWebhookUrl || callbackFullUrl}
                                  </code>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      void navigator.clipboard
                                        ?.writeText(bot.waWebhookUrl || callbackFullUrl)
                                        .then(() => onToast("已复制上行回调 URL"));
                                    }}
                                    className="inline-flex shrink-0 cursor-pointer items-center gap-0.5 text-[11px] text-foreground hover:underline"
                                  >
                                    <Copy className="size-3" /> 复制
                                  </button>
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-right">
                        {canEdit && (
                          <div className="inline-flex items-center justify-end gap-3 text-xs">
                            <button
                              type="button"
                              disabled={busyId === bot.id}
                              onClick={() => setEditingBot(bot)}
                              className="cursor-pointer text-muted-foreground transition-colors hover:text-foreground disabled:opacity-50"
                            >
                              编辑
                            </button>
                            <button
                              type="button"
                              disabled={busyId === bot.id}
                              onClick={() => void handleToggleEnabled(bot)}
                              className="cursor-pointer text-muted-foreground transition-colors hover:text-foreground disabled:opacity-50"
                            >
                              {bot.enabled ? "暂停使用" : "启用"}
                            </button>
                            <button
                              type="button"
                              disabled={busyId === bot.id}
                              onClick={() => void handleDelete(bot)}
                              className="cursor-pointer text-muted-foreground transition-colors hover:text-destructive disabled:opacity-50"
                            >
                              移除
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* 加私信渠道 / 编辑私信渠道弹窗 */}
      <PrivateBotDialog
        open={addOpen || editingBot !== null}
        editingBot={editingBot}
        waDefaults={waDefaults}
        identity={identity}
        workspaceId={workspaceId}
        onOpenChange={(open) => {
          if (!open) {
            setAddOpen(false);
            setEditingBot(null);
          } else {
            setAddOpen(true);
          }
        }}
        onSaved={() => {
          setAddOpen(false);
          setEditingBot(null);
          void load();
        }}
        onToast={onToast}
      />
    </div>
  );
}

function PrivateBotDialog({
  open,
  editingBot,
  waDefaults,
  identity,
  workspaceId,
  onOpenChange,
  onSaved,
  onToast,
}: {
  open: boolean;
  editingBot: PrivateBotItem | null;
  waDefaults: PrivateWaDefaults;
  identity: Caller;
  workspaceId: string | null;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
  onToast: (msg: string) => void;
}) {
  const [platform, setPlatform] = useState<PrivatePlatform>("whatsapp");
  const [name, setName] = useState("");
  const [token, setToken] = useState("");
  const [akId, setAkId] = useState("");
  const [custSpaceId, setCustSpaceId] = useState("");
  const [waFrom, setWaFrom] = useState("");
  const [companyId, setCompanyId] = useState("");
  const [whopUserId, setWhopUserId] = useState("");
  const [strategy, setStrategy] = useState("");
  const [qa, setQa] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    if (editingBot) {
      setPlatform(editingBot.platform);
      setName(editingBot.name);
      setToken("");
      setAkId(editingBot.akId);
      setCustSpaceId(editingBot.custSpaceId);
      setWaFrom(editingBot.waFrom);
      setCompanyId(editingBot.companyId);
      setWhopUserId(editingBot.whopUserId);
      setStrategy(editingBot.strategy);
      setQa(editingBot.qa);
    } else {
      setPlatform("whatsapp");
      setName("");
      setToken("");
      setAkId("");
      setCustSpaceId("");
      setWaFrom("");
      setCompanyId("");
      setWhopUserId("");
      setStrategy("");
      setQa("");
    }
  }, [editingBot, open]);

  const isWa = platform === "whatsapp";
  const isWhop = platform === "whop";
  const activeMeta = CHANNEL_CATALOG.find((c) => c.id === platform);

  const handleSubmit = async () => {
    if (!workspaceId || saving) return;
    if (!editingBot) {
      if (isWa) {
        if (!waDefaults.ak && (!akId.trim() || !token.trim())) {
          onToast("请填写阿里云 AccessKey ID 与 AccessKey Secret");
          return;
        }
        if (!waDefaults.instance && !custSpaceId.trim()) {
          onToast("请填写阿里云 ChatApp 实例 ID");
          return;
        }
        if (!waFrom.trim()) {
          onToast("请填写 WhatsApp 发件号码（含国家码）");
          return;
        }
      } else if (!token.trim()) {
        onToast("请填写机器人 Token / API Key");
        return;
      }
      if (isWhop && (!companyId.trim() || !whopUserId.trim())) {
        onToast("Whop 渠道需填写 Company ID 与坐席 user_id");
        return;
      }
    }

    setSaving(true);
    try {
      const publicOrigin = typeof window !== "undefined" ? window.location.origin : "";
      await privateApi.upsertBot(identity, workspaceId, {
        ...(editingBot ? { id: editingBot.id } : {}),
        platform,
        name: name.trim() || undefined,
        ...(token.trim() ? { token: token.trim() } : {}),
        ...(isWa ? { akId, custSpaceId, waFrom } : {}),
        ...(isWhop ? { companyId, whopUserId } : {}),
        strategy,
        qa,
        publicOrigin,
      });
      onToast(
        editingBot
          ? `已更新「${name.trim() || editingBot.name}」`
          : "私信渠道已接入，并已关联私域自动回复任务",
      );
      onSaved();
    } catch (err) {
      onToast(err instanceof ApiError ? err.message : "保存私信渠道失败");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[540px]">
        <DialogHeader>
          <DialogTitle>{editingBot ? `配置「${editingBot.name}」` : "加私信渠道"}</DialogTitle>
          <DialogDescription>接上后私信会统一汇总到「工作台 → 私信」收件箱。</DialogDescription>
        </DialogHeader>

        <div className="max-h-[68vh] space-y-3.5 overflow-y-auto pr-1 text-xs">
          {!editingBot && (
            <div className="grid grid-cols-4 gap-2">
              {CHANNEL_CATALOG.map((item) => {
                const selected = platform === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setPlatform(item.id)}
                    className={`flex cursor-pointer flex-col items-center gap-1.5 rounded-xl border px-2.5 py-2.5 text-center transition-colors ${
                      selected
                        ? "border-foreground bg-accent/50 font-semibold text-foreground"
                        : "border-border/70 bg-card text-muted-foreground hover:bg-muted/40"
                    }`}
                  >
                    <PlatformIcon platform={item.id} className="size-6" />
                    <span className="text-[12px]">{item.label}</span>
                  </button>
                );
              })}
            </div>
          )}

          {activeMeta && (
            <div className="rounded-lg border border-border/60 bg-muted/35 px-3 py-2 leading-relaxed text-muted-foreground">
              {activeMeta.guide}
            </div>
          )}

          <div className="space-y-1">
            <label htmlFor="pbot-name" className="font-medium text-foreground">
              备注名称（可选）
            </label>
            <Input
              id="pbot-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={`例如：${activeMeta?.label ?? ""} 北美客服号`}
            />
          </div>

          {isWa ? (
            <>
              <div className="space-y-1">
                <label htmlFor="pbot-wa-from" className="font-medium text-foreground">
                  WhatsApp 发件号码（含国家码）
                </label>
                <Input
                  id="pbot-wa-from"
                  value={waFrom}
                  onChange={(e) => setWaFrom(e.target.value)}
                  placeholder="例如 +86 173 0441 3121 或 14155552671"
                />
              </div>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <div className="space-y-1">
                  <label htmlFor="pbot-ak-id" className="font-medium text-foreground">
                    阿里云 AccessKey ID {waDefaults.ak ? "（已配默认，可留空）" : ""}
                  </label>
                  <Input
                    id="pbot-ak-id"
                    value={akId}
                    onChange={(e) => setAkId(e.target.value)}
                    placeholder={waDefaults.ak ? "默认使用部署级 AK" : "LTAI5t..."}
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="pbot-cust-space" className="font-medium text-foreground">
                    ChatApp 实例 ID {waDefaults.instance ? "（可自动匹配）" : ""}
                  </label>
                  <Input
                    id="pbot-cust-space"
                    value={custSpaceId}
                    onChange={(e) => setCustSpaceId(e.target.value)}
                    placeholder={waDefaults.instance || "cams-..."}
                  />
                </div>
              </div>
              <div className="space-y-1">
                <label htmlFor="pbot-wa-secret" className="font-medium text-foreground">
                  阿里云 AccessKey Secret
                  {editingBot ? "（留空保留原密钥）" : waDefaults.ak ? "（可留空）" : ""}
                </label>
                <Input
                  id="pbot-wa-secret"
                  type="password"
                  value={token}
                  onChange={(e) => setToken(e.target.value)}
                  placeholder="经网关信封加密保存，明文不落库"
                />
              </div>
            </>
          ) : (
            <div className="space-y-1">
              <label htmlFor="pbot-token" className="font-medium text-foreground">
                {isWhop ? "Whop API Key" : "机器人 Token"}
                {editingBot ? "（留空保留原密钥）" : ""}
              </label>
              <Input
                id="pbot-token"
                type="password"
                value={token}
                onChange={(e) => setToken(e.target.value)}
                placeholder={
                  platform === "telegram"
                    ? "123456789:ABCdefGHIjklMNOpqrSTUvwxYZ"
                    : "经网关信封加密保存，明文不落库"
                }
              />
            </div>
          )}

          {isWhop && (
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <div className="space-y-1">
                <label htmlFor="pbot-company-id" className="font-medium text-foreground">
                  Company ID
                </label>
                <Input
                  id="pbot-company-id"
                  value={companyId}
                  onChange={(e) => setCompanyId(e.target.value)}
                  placeholder="biz_..."
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="pbot-whop-uid" className="font-medium text-foreground">
                  坐席 user_id
                </label>
                <Input
                  id="pbot-whop-uid"
                  value={whopUserId}
                  onChange={(e) => setWhopUserId(e.target.value)}
                  placeholder="user_..."
                />
              </div>
            </div>
          )}

          <div className="space-y-1">
            <label htmlFor="pbot-strategy" className="font-medium text-foreground">
              独立回复 Agent 口吻与授权提醒策略（可选）
            </label>
            <textarea
              id="pbot-strategy"
              value={strategy}
              onChange={(e) => setStrategy(e.target.value)}
              rows={3}
              placeholder="例如：用简短友好的真人外贸销售口吻直接回答；涉及阶梯报价、定制交期或退款政策时提示人工核实后再发。"
              className="w-full rounded-lg border border-input bg-background px-3 py-2 text-xs leading-relaxed text-foreground outline-none focus:ring-1 focus:ring-ring"
            />
          </div>

          <div className="space-y-1">
            <label htmlFor="pbot-qa" className="font-medium text-foreground">
              渠道专属 QA 问答参考（可选）
            </label>
            <textarea
              id="pbot-qa"
              value={qa}
              onChange={(e) => setQa(e.target.value)}
              rows={3}
              placeholder={"Q: What is your MOQ?\nA: Standard MOQ is 100 pcs, custom logo 200 pcs."}
              className="w-full rounded-lg border border-input bg-background px-3 py-2 font-mono text-xs leading-relaxed text-foreground outline-none focus:ring-1 focus:ring-ring"
            />
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button size="sm" disabled={saving} onClick={() => void handleSubmit()}>
            {saving ? (
              <>
                <Loader2 className="size-3.5 animate-spin" /> 保存中…
              </>
            ) : (
              <>
                <Check className="size-3.5" /> {editingBot ? "保存修改" : "保存并接入"}
              </>
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
