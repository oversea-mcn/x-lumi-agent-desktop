import {
  Bell,
  CheckCircle2,
  Loader2,
  Mail,
  Pencil,
  Plus,
  Send,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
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
import { type Caller, type DeliveryChannelItem, deliveryChannelsApi } from "@/lib/api";

export function WorkspaceDeliveryChannelsCard({
  identity,
  workspaceId,
  userEmail,
  canWrite,
  onToast,
}: {
  identity: Caller;
  workspaceId: string | null;
  userEmail?: string | null;
  canWrite: boolean;
  onToast?: (msg: string) => void;
}) {
  const [items, setItems] = useState<DeliveryChannelItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<DeliveryChannelItem | null>(null);
  const [name, setName] = useState("");
  const [webhookUrl, setWebhookUrl] = useState("");
  const [signingSecret, setSigningSecret] = useState("");
  const [clearSecret, setClearSecret] = useState(false);
  const [isDefault, setIsDefault] = useState(true);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<DeliveryChannelItem | null>(null);
  const [deleting, setDeleting] = useState(false);

  const load = useCallback(async () => {
    if (!workspaceId) {
      setItems([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const list = await deliveryChannelsApi.list(identity, workspaceId);
      setItems(list);
    } catch (err) {
      setError(err instanceof Error ? err.message : "加载通知渠道失败");
    } finally {
      setLoading(false);
    }
  }, [identity, workspaceId]);

  useEffect(() => {
    void load();
  }, [load]);

  const openCreate = () => {
    setEditing(null);
    setName("");
    setWebhookUrl("");
    setSigningSecret("");
    setClearSecret(false);
    setIsDefault(items.length === 0);
    setFormError(null);
    setDialogOpen(true);
  };

  const openEdit = (item: DeliveryChannelItem) => {
    setEditing(item);
    setName(item.name);
    setWebhookUrl("");
    setSigningSecret("");
    setClearSecret(false);
    setIsDefault(item.isDefault);
    setFormError(null);
    setDialogOpen(true);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!workspaceId || saving) return;
    const trimmedName = name.trim();
    if (!trimmedName) {
      setFormError("请填写通道名称");
      return;
    }
    if (!editing && !webhookUrl.trim()) {
      setFormError("请填写飞书群机器人 Webhook 地址");
      return;
    }

    setSaving(true);
    setFormError(null);
    try {
      if (editing) {
        const body: Parameters<typeof deliveryChannelsApi.update>[2] = {
          name: trimmedName,
          isDefault,
        };
        if (webhookUrl.trim()) body.webhookUrl = webhookUrl.trim();
        if (clearSecret) body.signingSecret = null;
        else if (signingSecret.trim()) body.signingSecret = signingSecret.trim();
        await deliveryChannelsApi.update(identity, editing.id, body);
        onToast?.("通知渠道已更新");
      } else {
        await deliveryChannelsApi.create(identity, workspaceId, {
          name: trimmedName,
          webhookUrl: webhookUrl.trim(),
          signingSecret: signingSecret.trim() || null,
          isDefault,
          enabled: true,
        });
        onToast?.("已添加飞书通知群");
      }
      setDialogOpen(false);
      await load();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "保存失败，请检查地址格式");
    } finally {
      setSaving(false);
    }
  };

  const handleToggle = async (item: DeliveryChannelItem, enabled: boolean) => {
    if (!canWrite) return;
    try {
      const updated = await deliveryChannelsApi.update(identity, item.id, { enabled });
      setItems((prev) => prev.map((x) => (x.id === item.id ? updated : x)));
      onToast?.(enabled ? `已启用「${item.name}」` : `已停用「${item.name}」`);
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : "切换状态失败");
    }
  };

  const handleSetDefault = async (item: DeliveryChannelItem) => {
    if (!canWrite) return;
    try {
      await deliveryChannelsApi.update(identity, item.id, { isDefault: true });
      await load();
      onToast?.(`已将「${item.name}」设为默认通知群`);
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : "设置默认渠道失败");
    }
  };

  const handleTest = async (item: DeliveryChannelItem) => {
    if (!canWrite || testingId) return;
    setTestingId(item.id);
    try {
      const res = await deliveryChannelsApi.test(identity, item.id);
      if (res.ok) {
        onToast?.(`测试消息已发往「${item.name}」`);
      } else {
        onToast?.("测试消息没发出去，请检查机器人地址和签名设置");
      }
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : "发送测试消息失败");
    } finally {
      setTestingId(null);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    try {
      await deliveryChannelsApi.remove(identity, deleteTarget.id);
      setDeleteTarget(null);
      await load();
      onToast?.("已删除通知渠道");
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : "删除失败");
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* 邮件通知说明卡 */}
      <Card className="rounded-xl border-border/80 shadow-sm">
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Mail className="size-4 text-muted-foreground" />
              <CardTitle>邮件通知</CardTitle>
              <Badge variant="ok">已就绪</Badge>
            </div>
          </div>
          <CardDescription>
            定时任务开启邮件通知时，默认发送至任务创建人的登录邮箱
            {userEmail ? `（当前：${userEmail}）` : ""}，也可在单条任务中指定其他收件邮箱。
          </CardDescription>
        </CardHeader>
      </Card>

      {/* 飞书群机器人通道卡 */}
      <Card className="rounded-xl border-border/80 shadow-sm">
        <CardHeader>
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <Bell className="size-4 shrink-0 text-muted-foreground" />
                <CardTitle>飞书群机器人</CardTitle>
                <Badge variant="secondary" className="font-mono text-[11px]">
                  {items.length}/10
                </Badge>
              </div>
              <CardDescription className="mt-1">
                添加飞书 / Lark
                自定义机器人地址，定时任务产出待签核卡片或发现异常时直接推送到群。地址与签名密钥均加密存储。
              </CardDescription>
            </div>
            {canWrite && workspaceId && (
              <Button size="sm" className="shrink-0 rounded-full px-4" onClick={openCreate}>
                <Plus className="size-4" /> 添加飞书群
              </Button>
            )}
          </div>
        </CardHeader>
        <CardContent>
          {loading ? (
            <div className="flex items-center justify-center py-10 text-xs text-muted-foreground">
              <Loader2 className="mr-2 size-4 animate-spin" /> 加载中…
            </div>
          ) : error ? (
            <div className="rounded-xl border border-border bg-muted/40 px-4 py-3 text-xs text-destructive">
              {error}
            </div>
          ) : items.length === 0 ? (
            <div className="rounded-xl border border-dashed border-border px-5 py-8 text-center">
              <p className="text-sm font-medium text-foreground">还没有配置飞书通知群</p>
              <p className="mt-1 text-xs text-muted-foreground">
                在飞书群设置中添加「自定义机器人」，复制 Webhook 地址填进来即可使用。
              </p>
              {canWrite && workspaceId && (
                <Button
                  size="sm"
                  variant="outline"
                  className="mt-4 rounded-full"
                  onClick={openCreate}
                >
                  <Plus className="size-3.5" /> 添加第一个飞书群
                </Button>
              )}
            </div>
          ) : (
            <div className="divide-y divide-border/60 overflow-hidden rounded-xl border border-border/80">
              {items.map((item) => (
                <div
                  key={item.id}
                  className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold text-foreground">{item.name}</span>
                      {item.isDefault && <Badge variant="ok">默认</Badge>}
                      {!item.enabled && <Badge variant="outline">已停用</Badge>}
                      {item.hasSigningSecret && (
                        <Badge variant="secondary" className="gap-1">
                          <ShieldCheck className="size-3" /> 已开启签名校验
                        </Badge>
                      )}
                    </div>
                    <p className="mt-1 truncate font-mono text-xs text-muted-foreground">
                      {item.maskedWebhook}
                    </p>
                  </div>

                  {canWrite && (
                    <div className="flex items-center gap-1.5">
                      {!item.isDefault && item.enabled && (
                        <Button
                          size="xs"
                          variant="ghost"
                          className="text-xs text-muted-foreground"
                          onClick={() => void handleSetDefault(item)}
                        >
                          设为默认
                        </Button>
                      )}
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={testingId === item.id}
                        onClick={() => void handleTest(item)}
                      >
                        {testingId === item.id ? (
                          <Loader2 className="size-3 animate-spin" />
                        ) : (
                          <Send className="size-3" />
                        )}
                        发测试消息
                      </Button>
                      <Button
                        size="xs"
                        variant="ghost"
                        aria-label={`编辑 ${item.name}`}
                        onClick={() => openEdit(item)}
                      >
                        <Pencil className="size-3.5" />
                      </Button>
                      <Button
                        size="xs"
                        variant="ghost"
                        aria-label={`删除 ${item.name}`}
                        className="text-muted-foreground hover:text-destructive"
                        onClick={() => setDeleteTarget(item)}
                      >
                        <Trash2 className="size-3.5" />
                      </Button>
                      <div className="pl-1">
                        <Switch
                          checked={item.enabled}
                          onCheckedChange={(v) => void handleToggle(item, v)}
                          aria-label={`开关 ${item.name}`}
                        />
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {/* 创建 / 编辑弹窗 */}
      <Dialog open={dialogOpen} onOpenChange={(o) => !saving && setDialogOpen(o)}>
        <DialogContent className="rounded-2xl sm:max-w-[480px]">
          <DialogHeader>
            <DialogTitle>{editing ? "编辑飞书群机器人" : "添加飞书群机器人"}</DialogTitle>
            <DialogDescription>
              仅支持飞书或 Lark 官方自定义机器人 HTTPS 地址，保存后自动加密，不再明文展示。
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
            <div className="space-y-1.5">
              <label htmlFor="dch-name" className="text-xs font-medium text-foreground">
                群名称
              </label>
              <Input
                id="dch-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="例如：海外运营日报群"
                maxLength={80}
                required
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="dch-url" className="text-xs font-medium text-foreground">
                机器人 Webhook 地址{editing ? "（留空保留原地址）" : ""}
              </label>
              <Input
                id="dch-url"
                value={webhookUrl}
                onChange={(e) => setWebhookUrl(e.target.value)}
                placeholder={
                  editing
                    ? editing.maskedWebhook
                    : "https://open.feishu.cn/open-apis/bot/v2/hook/..."
                }
                required={!editing}
              />
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label htmlFor="dch-secret" className="text-xs font-medium text-foreground">
                  签名密钥（可选）
                </label>
                {editing?.hasSigningSecret && (
                  <button
                    type="button"
                    onClick={() => setClearSecret((v) => !v)}
                    className="cursor-pointer text-[11px] text-muted-foreground hover:text-destructive"
                  >
                    {clearSecret ? "取消清空" : "清空已存密钥"}
                  </button>
                )}
              </div>
              <Input
                id="dch-secret"
                type="password"
                value={signingSecret}
                disabled={clearSecret}
                onChange={(e) => setSigningSecret(e.target.value)}
                placeholder={
                  clearSecret
                    ? "保存后将清空签名密钥"
                    : editing?.hasSigningSecret
                      ? "已设置签名密钥，留空保持不变"
                      : "如果在飞书机器人里开启了签名校验，填在这里"
                }
              />
            </div>

            <div className="flex items-center justify-between rounded-xl border border-border/80 px-3.5 py-2.5 text-sm">
              <div>
                <div className="text-xs font-medium text-foreground">设为默认飞书通知群</div>
                <div className="text-[11px] text-muted-foreground">
                  定时任务未指定具体群时，优先发到这里
                </div>
              </div>
              <Switch
                checked={isDefault}
                onCheckedChange={setIsDefault}
                aria-label="设为默认通知群"
              />
            </div>

            {formError && (
              <div className="rounded-lg bg-[var(--status-err-bg)] px-3 py-2 text-xs text-[var(--status-err-fg)]">
                {formError}
              </div>
            )}

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                className="rounded-full"
                disabled={saving}
                onClick={() => setDialogOpen(false)}
              >
                取消
              </Button>
              <Button type="submit" className="rounded-full" disabled={saving}>
                {saving ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <CheckCircle2 className="size-3.5" />
                )}
                {editing ? "保存修改" : "添加"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* 删除确认弹窗 */}
      <Dialog
        open={Boolean(deleteTarget)}
        onOpenChange={(o) => !deleting && !o && setDeleteTarget(null)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>删除通知渠道</DialogTitle>
            <DialogDescription>
              确定删除「{deleteTarget?.name}」吗？删除后绑定到这个群的定时任务将不再收到飞书推送。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" disabled={deleting} onClick={() => setDeleteTarget(null)}>
              取消
            </Button>
            <Button variant="destructive" disabled={deleting} onClick={() => void handleDelete()}>
              {deleting ? "删除中…" : "确认删除"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
