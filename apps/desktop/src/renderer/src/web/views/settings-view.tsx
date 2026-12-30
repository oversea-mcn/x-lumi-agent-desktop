import type { EngineKind, SessionRuntimeState } from "@lumi-desktop/shared";
import {
  Bell,
  Check,
  Download,
  ExternalLink,
  KeyRound,
  Plug,
  RefreshCw,
  Settings2,
  Trash2,
  Users,
} from "lucide-react";
import { useEffect, useState } from "react";
import { TenantMembersCard } from "@/components/settings/tenant-members-card";
import { WorkspaceDeliveryChannelsCard } from "@/components/settings/workspace-delivery-channels-card";
import { WorkspaceEnvVarsCard } from "@/components/settings/workspace-env-vars-card";
import { WorkspaceMcpServersCard } from "@/components/settings/workspace-mcp-servers-card";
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
import { type Caller, DEV_AUTH, type Me, type TenantQuota, type Workspace } from "@/lib/api";
import { formatQuotaCycleLabel, formatQuotaResetLabel, quotaDaysLeft } from "@/lib/quota";
import { type ThemeMode, useUiStore } from "@/store/ui";
import type { UpdateStatus } from "../../../../preload/index.ts";

const ROLE_LABELS: Record<Me["role"], string> = {
  owner: "负责人",
  admin: "管理员",
  operator: "运营",
  viewer: "只读",
};

const ENGINE_OPTIONS: ReadonlyArray<{ kind: EngineKind; label: string }> = [
  { kind: "pi", label: "Lumi 内置" },
  { kind: "acp-claude", label: "Claude Code" },
  { kind: "acp-codex", label: "Codex" },
  { kind: "acp-antigravity", label: "Antigravity" },
  { kind: "acp-gemini", label: "Gemini CLI" },
];

export type SettingsTab = "general" | "members" | "notifications" | "env" | "mcp";

export function SettingsView({
  identity,
  me,
  quota,
  quotaLoading,
  quotaError,
  onRefreshQuota,
  workspaces,
  workspaceLimit,
  activeWorkspaceId,
  initialTab,
  defaultRuntime,
  availableEngines,
  runtimeCatalogs,
  onChangeDefaultRuntime,
  onSelectWorkspace,
  onOpenNewWorkspace,
  onOpenWorkspaceOnboarding,
  onDeleteWorkspace,
  onSignOut,
  onToast,
  onTenantSwitched,
  updateStatus,
  onCheckForUpdates,
  onInstallUpdate,
  onOpenUpdateReleaseUrl,
}: {
  identity: Caller;
  me: Me;
  quota?: TenantQuota | null;
  quotaLoading?: boolean;
  quotaError?: string | null;
  onRefreshQuota?: () => void;
  workspaces: Workspace[];
  workspaceLimit: number;
  activeWorkspaceId: string | null;
  initialTab?: SettingsTab;
  defaultRuntime?: { engineKind: EngineKind; modelId: string | null };
  availableEngines?: Partial<Record<EngineKind, boolean>>;
  runtimeCatalogs?: Partial<Record<EngineKind, SessionRuntimeState>>;
  onChangeDefaultRuntime?: (next: {
    engineKind: EngineKind;
    modelId: string | null;
  }) => Promise<void> | void;
  onSelectWorkspace: (id: string) => void;
  onOpenNewWorkspace: () => void;
  onOpenWorkspaceOnboarding: (id: string) => void;
  onDeleteWorkspace: (id: string) => Promise<boolean>;
  onSignOut: () => void;
  onToast?: (msg: string) => void;
  onTenantSwitched?: () => void | Promise<void>;
  updateStatus?: UpdateStatus | null;
  onCheckForUpdates?: () => void;
  onInstallUpdate?: () => void;
  onOpenUpdateReleaseUrl?: (url: string) => void;
}) {
  const theme = useUiStore((s) => s.theme);
  const setTheme = useUiStore((s) => s.setTheme);
  const canCreateWorkspace = me.role === "owner" || me.role === "admin";
  const atLimit = workspaces.length >= workspaceLimit;
  const activeWs = workspaces.find((w) => w.id === activeWorkspaceId) ?? null;
  const [activeTab, setActiveTab] = useState<SettingsTab>(initialTab ?? "general");
  const [confirmTarget, setConfirmTarget] = useState<Workspace | null>(null);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    if (initialTab) setActiveTab(initialTab);
  }, [initialTab]);

  const tabs: Array<{ id: SettingsTab; label: string; icon: typeof Settings2 }> = [
    { id: "general", label: "通用设置", icon: Settings2 },
    { id: "members", label: "团队成员", icon: Users },
    { id: "notifications", label: "通知渠道", icon: Bell },
    { id: "env", label: "环境变量", icon: KeyRound },
    { id: "mcp", label: "远程 MCP", icon: Plug },
  ];
  const currentTab: SettingsTab = activeTab;

  const confirmDelete = async () => {
    if (!confirmTarget || deleting) return;
    setDeleting(true);
    try {
      const ok = await onDeleteWorkspace(confirmTarget.id);
      if (ok) setConfirmTarget(null);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="h-full overflow-y-auto px-7 py-5 [scrollbar-gutter:stable]">
      <div className="mx-auto flex w-full max-w-[1280px] flex-col gap-5">
        <div className="flex flex-col gap-3 border-b border-border/80">
          <div className="flex min-h-9 items-center">
            <h1 className="text-[20px] font-semibold tracking-tight text-foreground">
              工作空间设置
            </h1>
          </div>
          <div role="tablist" aria-label="设置分组" className="-mb-px flex items-center gap-1">
            {tabs.map((tab) => {
              const Icon = tab.icon;
              const selected = currentTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => setActiveTab(tab.id)}
                  className={`inline-flex cursor-pointer items-center gap-1.5 border-b-2 px-3 py-2 text-sm font-medium transition-colors ${
                    selected
                      ? "border-primary text-foreground"
                      : "border-transparent text-muted-foreground hover:text-foreground"
                  }`}
                >
                  <Icon className="size-3.5" />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {currentTab === "general" ? (
          <div className="grid items-start gap-4 lg:grid-cols-2">
            {/* 左列：本月额度 + 品牌空间 + 外观 */}
            <div className="space-y-4">
              <Card className="rounded-xl border-border/80 shadow-sm">
                <CardHeader>
                  <div className="flex items-center justify-between gap-2">
                    <CardTitle className="flex items-center gap-2">
                      本月额度
                      {quota?.configured && quota.exhausted && (
                        <span className="rounded-full bg-[var(--status-err-bg)] px-2 text-[11px] font-semibold leading-[18px] text-[var(--status-err-fg)]">
                          已用完
                        </span>
                      )}
                      {quota?.configured &&
                        !quota.unlimited &&
                        !quota.exhausted &&
                        quota.usagePct >= 80 && (
                          <span className="rounded-full bg-[var(--status-warn-bg)] px-2 text-[11px] font-semibold leading-[18px] text-[var(--status-warn-fg)]">
                            即将用完
                          </span>
                        )}
                      {quota?.configured && quota.unlimited && (
                        <Badge variant="secondary" className="text-[11px]">
                          不限额
                        </Badge>
                      )}
                    </CardTitle>
                    {onRefreshQuota && (
                      <Button
                        size="xs"
                        variant="ghost"
                        disabled={quotaLoading}
                        onClick={onRefreshQuota}
                        aria-label="刷新额度"
                        className="text-muted-foreground hover:text-foreground"
                      >
                        <RefreshCw className={`size-3.5 ${quotaLoading ? "animate-spin" : ""}`} />
                        刷新
                      </Button>
                    )}
                  </div>
                </CardHeader>
                <CardContent className="space-y-3">
                  {quotaLoading && !quota ? (
                    <div className="space-y-2.5">
                      <div className="h-8 w-20 animate-pulse rounded-md bg-muted" />
                      <div className="h-2.5 w-full animate-pulse rounded-full bg-muted" />
                    </div>
                  ) : !quota ? (
                    <div className="flex items-center justify-between gap-3 text-sm text-muted-foreground">
                      <span>{quotaError ?? "暂无法获取本月额度"}</span>
                      {onRefreshQuota && (
                        <Button size="xs" variant="outline" onClick={onRefreshQuota}>
                          重试
                        </Button>
                      )}
                    </div>
                  ) : !quota.configured ? (
                    <div className="space-y-1.5 text-[13px] leading-relaxed text-muted-foreground">
                      <p className="font-medium text-foreground">当前工作台尚未分配额度</p>
                      <p>请联系管理员为该工作台开通额度后开始使用。</p>
                    </div>
                  ) : quota.unlimited ? (
                    <div className="space-y-1.5 text-[13px] text-muted-foreground">
                      <div className="text-lg font-semibold text-foreground">不限额</div>
                      <p>当前工作台未设置月度额度上限，可正常发起对话与定时任务。</p>
                    </div>
                  ) : (
                    (() => {
                      const pct = Math.min(100, Math.max(0, quota.usagePct));
                      const resetLabel = formatQuotaResetLabel(quota.resetsAt);
                      const cycleLabel = formatQuotaCycleLabel(quota.limitReset);
                      const daysLeft = quotaDaysLeft(quota.resetsAt);
                      return (
                        <>
                          <div className="flex items-baseline justify-between gap-3">
                            <span
                              className={`font-mono text-3xl font-bold tabular-nums ${
                                quota.exhausted ? "text-[var(--status-err-fg)]" : "text-foreground"
                              }`}
                            >
                              {pct}%
                            </span>
                            {!quota.exhausted && (resetLabel || cycleLabel) && (
                              <span className="text-xs text-muted-foreground">
                                {cycleLabel && resetLabel
                                  ? `${cycleLabel}（下次 ${resetLabel}）`
                                  : cycleLabel || `${resetLabel} 重置`}
                              </span>
                            )}
                          </div>
                          {quota.exhausted ? (
                            <>
                              <div className="h-2.5 w-full rounded-full bg-[var(--status-err-fg)]" />
                              <div className="space-y-1.5 text-[13px] leading-relaxed text-foreground/90">
                                <p>
                                  <b>现在的影响：</b>
                                  新的对话与定时任务已暂停；已签核排期的发布照常执行。
                                </p>
                                {resetLabel && (
                                  <p>
                                    <b>什么时候恢复：</b>
                                    {resetLabel} 重置
                                    {daysLeft !== null ? `，还有 ${daysLeft} 天` : ""}
                                    ，届时自动恢复。
                                  </p>
                                )}
                                <p>
                                  <b>怎么加额度：</b>
                                  联系管理员调整工作台额度，调整后立刻恢复。
                                </p>
                              </div>
                            </>
                          ) : (
                            <>
                              <div className="h-2.5 w-full overflow-hidden rounded-full bg-muted">
                                <div
                                  className={`h-full rounded-full transition-all ${
                                    pct >= 80 ? "bg-[var(--status-warn-fg)]" : "bg-primary"
                                  }`}
                                  style={{ width: `${pct}%` }}
                                />
                              </div>
                              <p className="text-xs text-muted-foreground">
                                {pct >= 80
                                  ? "本月额度即将用完，用完后将暂停新的对话与定时任务，可提前联系管理员扩容。"
                                  : "当前工作台所有品牌空间共享本月额度。"}
                              </p>
                            </>
                          )}
                          {quotaError && (
                            <p className="text-xs text-[var(--status-err-fg)]">
                              刷新失败：{quotaError}
                            </p>
                          )}
                        </>
                      );
                    })()
                  )}
                </CardContent>
              </Card>

              <Card className="rounded-xl border-border/80 shadow-sm">
                <CardHeader>
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2">
                        <CardTitle>品牌空间</CardTitle>
                        <Badge variant="secondary" className="font-mono text-[11px]">
                          {workspaces.length}/{workspaceLimit}
                        </Badge>
                      </div>
                      <CardDescription>
                        每个工作台最多创建 {workspaceLimit}{" "}
                        个品牌空间，空间之间隔离运行环境与对话上下文
                      </CardDescription>
                    </div>
                    {canCreateWorkspace && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={atLimit}
                        onClick={onOpenNewWorkspace}
                      >
                        {atLimit ? "已达上限" : "新建品牌空间"}
                      </Button>
                    )}
                  </div>
                </CardHeader>
                <CardContent className="space-y-2">
                  {workspaces.length === 0 ? (
                    <p className="text-sm text-muted-foreground">还没有品牌空间。</p>
                  ) : (
                    workspaces.map((ws) => (
                      <div
                        key={ws.id}
                        className="flex items-center justify-between rounded-xl border border-border/70 px-3.5 py-2.5 text-sm"
                      >
                        <span className="font-medium text-foreground">{ws.name}</span>
                        <div className="flex items-center gap-2">
                          {canCreateWorkspace && (
                            <Button
                              size="xs"
                              variant="outline"
                              onClick={() => onOpenWorkspaceOnboarding(ws.id)}
                            >
                              品牌引导
                            </Button>
                          )}
                          {ws.id === activeWorkspaceId ? (
                            <Badge variant="ok">当前使用</Badge>
                          ) : (
                            <Button
                              size="xs"
                              variant="ghost"
                              onClick={() => onSelectWorkspace(ws.id)}
                            >
                              切换
                            </Button>
                          )}
                          {canCreateWorkspace && workspaces.length > 1 && (
                            <Button
                              size="xs"
                              variant="ghost"
                              aria-label={`删除 ${ws.name}`}
                              className="text-muted-foreground hover:text-destructive"
                              onClick={() => setConfirmTarget(ws)}
                            >
                              <Trash2 className="size-3.5" />
                            </Button>
                          )}
                        </div>
                      </div>
                    ))
                  )}
                </CardContent>
              </Card>

              <Card className="rounded-xl border-border/80 shadow-sm">
                <CardHeader>
                  <CardTitle>外观</CardTitle>
                  <CardDescription>选择界面明暗主题</CardDescription>
                </CardHeader>
                <CardContent className="divide-y divide-border/60 text-sm">
                  <div className="flex items-center justify-between gap-4 py-1">
                    <div>
                      <div className="font-medium text-foreground">界面主题</div>
                      <div className="text-xs text-muted-foreground">
                        随时切换浅色、深色或跟随系统
                      </div>
                    </div>
                    <div className="inline-flex rounded-full bg-muted p-0.5 text-xs">
                      {(
                        [
                          ["light", "浅色"],
                          ["dark", "深色"],
                          ["system", "跟随系统"],
                        ] as [ThemeMode, string][]
                      ).map(([k, label]) => (
                        <button
                          key={k}
                          type="button"
                          onClick={() => setTheme(k)}
                          className={`cursor-pointer rounded-full px-3 py-1 font-medium transition-colors ${
                            theme === k
                              ? "bg-card text-foreground shadow-xs"
                              : "text-muted-foreground hover:text-foreground"
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>
                </CardContent>
              </Card>
            </div>

            {/* 右列：默认运行时 + 当前账号 + 危险操作 */}
            <div className="space-y-4">
              {defaultRuntime && onChangeDefaultRuntime && (
                <Card className="rounded-xl border-border/80 shadow-sm">
                  <CardHeader>
                    <CardTitle>默认运行时</CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-3 text-sm">
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                      {ENGINE_OPTIONS.map((opt) => {
                        const avail = opt.kind === "pi" || Boolean(availableEngines?.[opt.kind]);
                        const selected = defaultRuntime.engineKind === opt.kind;
                        return (
                          <button
                            key={opt.kind}
                            type="button"
                            disabled={!avail}
                            onClick={() => {
                              const cat = runtimeCatalogs?.[opt.kind];
                              const nextModel =
                                cat?.currentModel ?? cat?.models?.[0]?.value ?? null;
                              void onChangeDefaultRuntime({
                                engineKind: opt.kind,
                                modelId: nextModel,
                              });
                            }}
                            className={`flex cursor-pointer items-center justify-between gap-1.5 rounded-lg border px-3 py-2 text-left text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                              selected
                                ? "border-foreground bg-muted text-foreground"
                                : "border-border/80 bg-card text-foreground/80 hover:border-foreground/30 hover:text-foreground"
                            }`}
                          >
                            <span className="truncate">{opt.label}</span>
                            {selected && <Check className="size-3.5 shrink-0" />}
                          </button>
                        );
                      })}
                    </div>

                    {(() => {
                      const models = runtimeCatalogs?.[defaultRuntime.engineKind]?.models ?? [];
                      if (models.length === 0) return null;
                      return (
                        <div className="flex items-center justify-between gap-3 border-t border-border/60 pt-3">
                          <span className="text-xs text-muted-foreground">默认模型</span>
                          <select
                            aria-label="默认模型"
                            value={defaultRuntime.modelId ?? models[0]?.value ?? ""}
                            onChange={(e) =>
                              void onChangeDefaultRuntime({
                                engineKind: defaultRuntime.engineKind,
                                modelId: e.target.value || null,
                              })
                            }
                            className="h-8 max-w-[240px] cursor-pointer rounded-lg border border-border bg-card px-2.5 text-xs text-foreground outline-none"
                          >
                            {models.map((m) => (
                              <option key={m.value} value={m.value}>
                                {m.name}
                              </option>
                            ))}
                          </select>
                        </div>
                      );
                    })()}
                  </CardContent>
                </Card>
              )}

              <Card className="rounded-xl border-border/80 shadow-sm">
                <CardHeader>
                  <CardTitle>当前账号</CardTitle>
                  <CardDescription>已登录身份与权限范围</CardDescription>
                </CardHeader>
                <CardContent className="divide-y divide-border/60 text-sm">
                  <div className="flex items-center justify-between gap-4 py-2.5 first:pt-0">
                    <span className="text-muted-foreground">账号</span>
                    <span className="font-medium text-foreground">{me.email ?? me.tenantId}</span>
                  </div>
                  <div className="flex items-center justify-between gap-4 py-2.5">
                    <span className="text-muted-foreground">角色</span>
                    <Badge variant="secondary">{ROLE_LABELS[me.role]}</Badge>
                  </div>
                  <div className="pt-3">
                    <Button variant="outline" size="sm" onClick={onSignOut}>
                      {DEV_AUTH ? "切换身份" : "退出登录"}
                    </Button>
                  </div>
                </CardContent>
              </Card>

              {updateStatus && (
                <Card className="rounded-xl border-border/80 shadow-sm">
                  <CardHeader>
                    <CardTitle>应用版本</CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-3 text-sm">
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="font-mono font-medium text-foreground">
                          v{updateStatus.currentVersion}
                        </span>
                        {updateStatus.stage === "checking" && (
                          <span className="text-xs text-muted-foreground">检查中…</span>
                        )}
                        {updateStatus.stage === "downloading" && (
                          <span className="font-mono text-xs tabular-nums text-muted-foreground">
                            下载中 {updateStatus.progress ?? 0}%
                          </span>
                        )}
                        {updateStatus.stage === "downloaded" && updateStatus.latestVersion && (
                          <Badge variant="ok">v{updateStatus.latestVersion} 已就绪</Badge>
                        )}
                        {updateStatus.stage === "available" && updateStatus.latestVersion && (
                          <Badge variant="secondary">v{updateStatus.latestVersion} 可用</Badge>
                        )}
                        {updateStatus.stage === "up-to-date" && (
                          <span className="text-xs text-muted-foreground">已是最新</span>
                        )}
                        {updateStatus.stage === "unsupported" && (
                          <span className="text-xs text-muted-foreground">开发模式</span>
                        )}
                        {updateStatus.stage === "error" && (
                          <span className="truncate text-xs text-[var(--status-err-fg)]">
                            {updateStatus.error ?? "检查失败"}
                          </span>
                        )}
                      </div>

                      {updateStatus.stage === "downloaded" && onInstallUpdate ? (
                        <Button size="sm" onClick={onInstallUpdate}>
                          <Download className="size-3.5" />
                          重启并更新
                        </Button>
                      ) : updateStatus.manualDownloadOnly &&
                        updateStatus.releaseUrl &&
                        (updateStatus.stage === "available" || updateStatus.stage === "error") &&
                        onOpenUpdateReleaseUrl ? (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            if (updateStatus.releaseUrl) {
                              onOpenUpdateReleaseUrl(updateStatus.releaseUrl);
                            }
                          }}
                        >
                          <ExternalLink className="size-3.5" />
                          前往下载
                        </Button>
                      ) : onCheckForUpdates ? (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={
                            updateStatus.stage === "checking" ||
                            updateStatus.stage === "downloading"
                          }
                          onClick={onCheckForUpdates}
                        >
                          <RefreshCw
                            className={`size-3.5 ${
                              updateStatus.stage === "checking" ? "animate-spin" : ""
                            }`}
                          />
                          检查更新
                        </Button>
                      ) : null}
                    </div>

                    {updateStatus.stage === "downloading" && (
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                        <div
                          className="h-full rounded-full bg-primary transition-all"
                          style={{ width: `${updateStatus.progress ?? 0}%` }}
                        />
                      </div>
                    )}
                  </CardContent>
                </Card>
              )}

              {canCreateWorkspace && activeWs && workspaces.length > 1 && (
                <Card className="rounded-xl border-[var(--status-err-fg)]/25 shadow-sm">
                  <CardHeader>
                    <CardTitle className="text-[var(--status-err-fg)]">危险操作</CardTitle>
                    <CardDescription>
                      删除当前品牌空间「{activeWs.name}」后将从工作台隐藏，且不再占用空间名额。
                    </CardDescription>
                  </CardHeader>
                  <CardContent>
                    <Button
                      size="sm"
                      variant="destructive"
                      onClick={() => setConfirmTarget(activeWs)}
                    >
                      <Trash2 className="size-3.5" />
                      删除当前空间
                    </Button>
                  </CardContent>
                </Card>
              )}
            </div>
          </div>
        ) : currentTab === "members" ? (
          <div className="max-w-4xl">
            <TenantMembersCard
              identity={identity}
              me={me}
              onToast={onToast}
              onTenantSwitched={onTenantSwitched}
            />
          </div>
        ) : currentTab === "notifications" ? (
          <div className="max-w-4xl">
            <WorkspaceDeliveryChannelsCard
              identity={identity}
              workspaceId={activeWorkspaceId}
              userEmail={me.email}
              canWrite={me.role !== "viewer"}
              onToast={onToast}
            />
          </div>
        ) : currentTab === "env" ? (
          <div className="max-w-4xl">
            <WorkspaceEnvVarsCard identity={identity} canWrite={me.role !== "viewer"} />
          </div>
        ) : (
          <div className="max-w-4xl">
            <WorkspaceMcpServersCard identity={identity} canWrite={me.role !== "viewer"} />
          </div>
        )}
      </div>

      <Dialog
        open={Boolean(confirmTarget)}
        onOpenChange={(open) => !open && setConfirmTarget(null)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>删除品牌空间</DialogTitle>
            <DialogDescription>
              确定删除「{confirmTarget?.name}
              」吗？删除后该空间将从工作台隐藏，且不再占用空间名额（历史记录仍按审计要求保留）。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={deleting}
              onClick={() => setConfirmTarget(null)}
            >
              取消
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={deleting}
              onClick={() => void confirmDelete()}
            >
              {deleting ? "删除中…" : "确认删除"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
