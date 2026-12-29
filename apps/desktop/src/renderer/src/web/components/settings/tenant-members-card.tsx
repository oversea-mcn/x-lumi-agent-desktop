import { ArrowLeftRight, Loader2, Trash2, UserPlus, Users } from "lucide-react";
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
import {
  authApi,
  type Caller,
  DEV_AUTH,
  type InvitableRole,
  type Me,
  membersApi,
  type TenantMember,
  type TenantOption,
} from "@/lib/api";

const ROLE_LABELS: Record<Me["role"], string> = {
  owner: "负责人",
  admin: "管理员",
  operator: "运营",
  viewer: "只读",
};

const INVITABLE_ROLE_OPTIONS: Array<{ value: InvitableRole; label: string; desc: string }> = [
  { value: "operator", label: "运营", desc: "可对话、管理素材和签核发布" },
  { value: "admin", label: "管理员", desc: "可管理工作空间与团队成员" },
  { value: "viewer", label: "只读", desc: "仅查看对话与数据" },
];

function formatDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit" });
}

export function TenantMembersCard({
  identity,
  me,
  onToast,
  onTenantSwitched,
}: {
  identity: Caller;
  me: Me;
  onToast?: (msg: string) => void;
  onTenantSwitched?: () => void | Promise<void>;
}) {
  const canManage = me.role === "owner" || me.role === "admin";
  const [tenantName, setTenantName] = useState<string>("");
  const [members, setMembers] = useState<TenantMember[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<InvitableRole>("operator");
  const [inviting, setInviting] = useState(false);

  const [updatingUserId, setUpdatingUserId] = useState<string | null>(null);
  const [removeTarget, setRemoveTarget] = useState<TenantMember | null>(null);
  const [removing, setRemoving] = useState(false);

  const [tenants, setTenants] = useState<TenantOption[]>([]);
  const [switchingTenantId, setSwitchingTenantId] = useState<string | null>(null);

  const loadMembers = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await membersApi.list(identity);
      setTenantName(res.tenantName);
      setMembers(res.members);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "加载团队成员失败");
    } finally {
      setLoading(false);
    }
  }, [identity]);

  useEffect(() => {
    void loadMembers();
  }, [loadMembers]);

  useEffect(() => {
    if (DEV_AUTH) return;
    let cancelled = false;
    authApi
      .listTenants()
      .then((res) => {
        if (!cancelled) setTenants(res.tenants);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const handleInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    const email = inviteEmail.trim().toLowerCase();
    if (!email || inviting) return;
    setInviting(true);
    try {
      const { member } = await membersApi.invite(identity, { email, role: inviteRole });
      setMembers((prev) => [...prev, member]);
      setInviteEmail("");
      onToast?.(`已邀请 ${member.email} 加入当前团队`);
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : "邀请成员失败");
    } finally {
      setInviting(false);
    }
  };

  const handleRoleChange = async (member: TenantMember, role: InvitableRole) => {
    if (updatingUserId) return;
    setUpdatingUserId(member.userId);
    try {
      const res = await membersApi.updateRole(identity, member.userId, role);
      setMembers((prev) => prev.map((m) => (m.userId === member.userId ? res.member : m)));
      onToast?.(`已将 ${member.email} 的角色调整为${ROLE_LABELS[role]}`);
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : "修改角色失败");
    } finally {
      setUpdatingUserId(null);
    }
  };

  const confirmRemove = async () => {
    if (!removeTarget || removing) return;
    setRemoving(true);
    try {
      await membersApi.remove(identity, removeTarget.userId);
      setMembers((prev) => prev.filter((m) => m.userId !== removeTarget.userId));
      onToast?.(`已将 ${removeTarget.email} 移出当前团队`);
      setRemoveTarget(null);
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : "移出成员失败");
    } finally {
      setRemoving(false);
    }
  };

  const handleSwitchTenant = async (targetTenantId: string) => {
    if (switchingTenantId || targetTenantId === me.tenantId) return;
    setSwitchingTenantId(targetTenantId);
    try {
      await authApi.switchTenant(targetTenantId);
      onToast?.("已切换团队");
      await onTenantSwitched?.();
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : "切换团队失败");
    } finally {
      setSwitchingTenantId(null);
    }
  };

  return (
    <div className="space-y-4">
      {canManage && (
        <Card className="rounded-xl border-border/80 shadow-sm">
          <CardHeader>
            <div className="flex items-center gap-2">
              <UserPlus className="size-4 text-harbor" />
              <CardTitle>邀请成员加入当前团队</CardTitle>
            </div>
            <CardDescription>
              添加后，对方在登录页输入该邮箱获取验证码即可直接进入当前团队（
              {tenantName || me.tenantId}
              ），无需额外注册。
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form
              onSubmit={(e) => void handleInvite(e)}
              className="flex flex-wrap items-center gap-2.5"
            >
              <Input
                type="email"
                value={inviteEmail}
                onChange={(e) => setInviteEmail(e.target.value)}
                placeholder="输入成员邮箱，例如 colleague@company.com"
                className="min-w-[240px] flex-1"
                disabled={inviting}
                required
              />
              <select
                aria-label="成员角色"
                value={inviteRole}
                onChange={(e) => setInviteRole(e.target.value as InvitableRole)}
                disabled={inviting}
                className="h-9 rounded-md border border-input bg-background px-3 text-sm text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              >
                {INVITABLE_ROLE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}（{opt.desc}）
                  </option>
                ))}
              </select>
              <Button type="submit" disabled={inviting || !inviteEmail.trim()}>
                {inviting ? (
                  <>
                    <Loader2 className="size-3.5 animate-spin" />
                    邀请中…
                  </>
                ) : (
                  <>
                    <UserPlus className="size-3.5" />
                    邀请加入
                  </>
                )}
              </Button>
            </form>
          </CardContent>
        </Card>
      )}

      <Card className="rounded-xl border-border/80 shadow-sm">
        <CardHeader>
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Users className="size-4 text-muted-foreground" />
              <CardTitle>团队成员</CardTitle>
              <Badge variant="secondary">{members.length} 人</Badge>
            </div>
            {tenantName && (
              <span className="text-xs text-muted-foreground">当前团队：{tenantName}</span>
            )}
          </div>
          <CardDescription>当前团队下共享所有品牌空间、素材与对话记录</CardDescription>
        </CardHeader>
        <CardContent>
          {loading ? (
            <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" />
              正在加载成员列表…
            </div>
          ) : loadError ? (
            <div className="flex items-center justify-between gap-3 py-4 text-sm text-[var(--status-err-fg)]">
              <span>{loadError}</span>
              <Button variant="outline" size="sm" onClick={() => void loadMembers()}>
                重试
              </Button>
            </div>
          ) : members.length === 0 ? (
            <p className="py-4 text-sm text-muted-foreground">暂无成员记录</p>
          ) : (
            <div className="divide-y divide-border/60">
              {members.map((m) => {
                const editable = canManage && m.role !== "owner" && !m.isSelf;
                return (
                  <div
                    key={m.userId}
                    className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-sm font-medium text-foreground">
                          {m.email}
                        </span>
                        {m.isSelf && <Badge variant="secondary">我</Badge>}
                      </div>
                      <div className="mt-0.5 text-xs text-muted-foreground">
                        加入于 {formatDate(m.createdAt)}
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-2">
                      {editable ? (
                        <select
                          aria-label={`修改 ${m.email} 角色`}
                          value={m.role}
                          disabled={updatingUserId === m.userId}
                          onChange={(e) =>
                            void handleRoleChange(m, e.target.value as InvitableRole)
                          }
                          className="h-8 rounded-md border border-input bg-background px-2.5 text-xs text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                        >
                          {INVITABLE_ROLE_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <Badge variant={m.role === "owner" ? "default" : "secondary"}>
                          {ROLE_LABELS[m.role]}
                        </Badge>
                      )}

                      {editable && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => setRemoveTarget(m)}
                          className="h-8 px-2 text-xs text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                          aria-label={`移出 ${m.email}`}
                        >
                          <Trash2 className="size-3.5" />
                        </Button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

      {!DEV_AUTH && tenants.length > 1 && (
        <Card className="rounded-xl border-border/80 shadow-sm">
          <CardHeader>
            <div className="flex items-center gap-2">
              <ArrowLeftRight className="size-4 text-muted-foreground" />
              <CardTitle>切换团队</CardTitle>
              <Badge variant="secondary">{tenants.length} 个</Badge>
            </div>
            <CardDescription>你的邮箱已加入多个团队，点击即可切换当前工作环境</CardDescription>
          </CardHeader>
          <CardContent className="divide-y divide-border/60">
            {tenants.map((t) => {
              const current = t.tenantId === me.tenantId;
              const busy = switchingTenantId === t.tenantId;
              return (
                <div
                  key={t.tenantId}
                  className="flex items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-sm font-medium text-foreground">
                        {t.tenantName}
                      </span>
                      <Badge variant="secondary">{ROLE_LABELS[t.role]}</Badge>
                    </div>
                  </div>
                  {current ? (
                    <Badge variant="ok">当前</Badge>
                  ) : (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={Boolean(switchingTenantId)}
                      onClick={() => void handleSwitchTenant(t.tenantId)}
                    >
                      {busy ? (
                        <>
                          <Loader2 className="size-3.5 animate-spin" />
                          切换中…
                        </>
                      ) : (
                        "进入"
                      )}
                    </Button>
                  )}
                </div>
              );
            })}
          </CardContent>
        </Card>
      )}

      <Dialog open={Boolean(removeTarget)} onOpenChange={(open) => !open && setRemoveTarget(null)}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>移出团队成员</DialogTitle>
            <DialogDescription>
              确定将「{removeTarget?.email}」移出当前团队吗？移出后对方将立即失去访问权限。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={removing}
              onClick={() => setRemoveTarget(null)}
            >
              取消
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={removing}
              onClick={() => void confirmRemove()}
            >
              {removing ? "移出中…" : "确认移出"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
