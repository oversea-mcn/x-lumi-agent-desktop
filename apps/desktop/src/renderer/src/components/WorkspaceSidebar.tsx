import type { SessionDto } from "@lumi-desktop/shared";
import {
  BarChart3,
  CalendarClock,
  Check,
  CheckCircle2,
  ChevronDown,
  Compass,
  Download,
  ExternalLink,
  FolderOpen,
  LayoutGrid,
  Loader2,
  LogOut,
  PanelLeft,
  Plus,
  RefreshCw,
  Settings,
  Sparkles,
  SquarePen,
  Users,
  X,
} from "lucide-react";
import { useState } from "react";
import { NotificationBell } from "@/components/layout/notification-bell";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { Workspace as CloudWorkspace, TenantQuota } from "@/lib/api";
import { formatQuotaResetLabel } from "@/lib/quota";
import type { UpdateStatus } from "../../../preload/index.ts";

export type MainViewKind =
  | "chat"
  | "tasks"
  | "ops"
  | "data"
  | "assets"
  | "accounts"
  | "onboarding"
  | "settings";

interface WorkspaceSidebarProps {
  isMac?: boolean;
  activeView: MainViewKind;
  onChangeView: (view: MainViewKind) => void;
  onToggleSidebar: () => void;
  cloudWorkspaces: CloudWorkspace[];
  selectedCloudWsId: string | null;
  cloudSignedIn: boolean;
  cloudCanWrite: boolean;
  quota: TenantQuota | null;
  theme: "light" | "dark";
  onChangeTheme: (t: "light" | "dark") => void;
  onSelectCloudWorkspace: (wsId: string) => void;
  onNewCloudWorkspace: () => void;
  onOpenWorkspaceOnboarding: () => void;
  onOpenWorkspaceSettings: () => void;
  activeWorkspaceId: string | null;
  sessions: SessionDto[];
  selectedSessionId: string | null;
  activeRunSessionId: string | null;
  accountEmail: string | null;
  onSelectSession: (wsId: string, sessionId: string) => void;
  onCreateSession: (wsId: string) => void;
  onOpenLogin: () => void;
  onOpenRuntimeWizard: () => void;
  onOpenLocalSettings: () => void;
  onSignOut: () => void;
  updateStatus: UpdateStatus | null;
  onCheckForUpdates: () => void;
  onInstallUpdate: () => void;
  onOpenUpdateReleaseUrl: (url: string) => void;
}

const NAV_ITEMS: { id: MainViewKind; label: string; icon: typeof SquarePen }[] = [
  { id: "chat", label: "新任务", icon: SquarePen },
  { id: "tasks", label: "定时任务", icon: CalendarClock },
  { id: "ops", label: "工作台", icon: LayoutGrid },
  { id: "data", label: "数据看板", icon: BarChart3 },
  { id: "assets", label: "资产库", icon: FolderOpen },
  { id: "accounts", label: "账号", icon: Users },
];

/**
 * 1:1 还原 x-lumi-agent/apps/web/src/components/layout/sidebar.tsx
 */
export function WorkspaceSidebar({
  isMac = false,
  activeView,
  onChangeView,
  onToggleSidebar,
  cloudWorkspaces,
  selectedCloudWsId,
  cloudSignedIn,
  cloudCanWrite,
  quota,
  theme,
  onChangeTheme,
  onSelectCloudWorkspace,
  onNewCloudWorkspace,
  onOpenWorkspaceOnboarding,
  onOpenWorkspaceSettings,
  activeWorkspaceId,
  sessions,
  selectedSessionId,
  activeRunSessionId,
  accountEmail,
  onSelectSession,
  onCreateSession,
  onOpenLogin,
  onOpenRuntimeWizard,
  onOpenLocalSettings,
  onSignOut,
  updateStatus,
  onCheckForUpdates,
  onInstallUpdate,
  onOpenUpdateReleaseUrl,
}: WorkspaceSidebarProps) {
  const [wsMenuOpen, setWsMenuOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [updateBannerDismissedVersion, setUpdateBannerDismissedVersion] = useState<string | null>(
    null,
  );

  const showUpdateBanner = Boolean(
    updateStatus?.latestVersion &&
      updateBannerDismissedVersion !== updateStatus.latestVersion &&
      (updateStatus.stage === "downloading" ||
        updateStatus.stage === "downloaded" ||
        (updateStatus.stage === "error" && updateStatus.manualDownloadOnly)),
  );

  const activeCloudWs = cloudWorkspaces.find((w) => w.id === selectedCloudWsId) ?? null;
  const displayName = accountEmail ?? "登录 Lumi";
  const initial = (displayName[0] ?? "L").toUpperCase();

  return (
    <aside
      className={`relative flex h-full w-[248px] shrink-0 select-none flex-col border-r border-sidebar-border bg-sidebar px-2.5 pb-2.5 ${
        isMac ? "pt-9" : "pt-2.5"
      }`}
    >
      {isMac && <div className="titlebar-drag absolute inset-x-0 top-0 h-9" />}
      {/* 顶栏：品牌空间切换 + 通知铃铛 + 收起按钮（对齐截图） */}
      <div className="titlebar-drag mb-2 flex items-center justify-between gap-1 px-1">
        <Popover open={wsMenuOpen} onOpenChange={setWsMenuOpen}>
          <PopoverTrigger asChild>
            <button
              type="button"
              className="titlebar-no-drag flex min-w-0 cursor-pointer items-center gap-2 rounded-lg px-1.5 py-1 text-left transition-colors hover:bg-sidebar-accent"
            >
              <span className="grid size-5 shrink-0 place-items-center rounded-md bg-primary text-[11px] font-bold text-primary-foreground">
                L
              </span>
              <span className="truncate text-[15px] font-semibold tracking-tight text-foreground">
                {activeCloudWs?.name ?? "Lumi"}
              </span>
              <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
            </button>
          </PopoverTrigger>
          <PopoverContent align="start" sideOffset={6} className="w-60 p-1.5">
            <div className="px-2 py-1 text-[11px] font-medium text-muted-foreground">品牌空间</div>
            <div className="space-y-0.5">
              {cloudWorkspaces.length === 0 ? (
                <div className="px-2 py-1.5 text-xs text-muted-foreground">还没有工作区</div>
              ) : (
                cloudWorkspaces.map((ws) => {
                  const active = ws.id === selectedCloudWsId;
                  return (
                    <button
                      key={ws.id}
                      type="button"
                      onClick={() => {
                        onSelectCloudWorkspace(ws.id);
                        setWsMenuOpen(false);
                      }}
                      className={`flex w-full cursor-pointer items-center justify-between rounded-md px-2 py-1.5 text-left text-[13px] transition-colors ${
                        active
                          ? "bg-muted font-medium text-foreground"
                          : "text-foreground/80 hover:bg-muted/60"
                      }`}
                    >
                      <span className="truncate">{ws.name}</span>
                      {active && <Check className="size-3.5 shrink-0 text-foreground" />}
                    </button>
                  );
                })
              )}
            </div>
            <div className="mt-1.5 space-y-0.5 border-t border-border pt-1.5">
              <button
                type="button"
                onClick={() => {
                  setWsMenuOpen(false);
                  onNewCloudWorkspace();
                }}
                className="flex w-full cursor-pointer items-center gap-1.5 rounded-md px-2 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
              >
                <Plus className="size-3.5" />
                <span>新建品牌空间</span>
              </button>
              {activeCloudWs && (
                <button
                  type="button"
                  onClick={() => {
                    setWsMenuOpen(false);
                    onOpenWorkspaceOnboarding();
                  }}
                  className="flex w-full cursor-pointer items-center gap-1.5 rounded-md px-2 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
                >
                  <Sparkles className="size-3.5" />
                  <span>空间初始化引导</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setWsMenuOpen(false);
                  onOpenWorkspaceSettings();
                }}
                className="flex w-full cursor-pointer items-center gap-1.5 rounded-md px-2 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
              >
                <Settings className="size-3.5" />
                <span>空间设置</span>
              </button>
            </div>
          </PopoverContent>
        </Popover>

        <div className="titlebar-no-drag flex shrink-0 items-center gap-0.5">
          {cloudSignedIn && (
            <NotificationBell
              identity={null}
              workspaceId={selectedCloudWsId}
              canWrite={cloudCanWrite}
              onOpenConversation={() => onChangeView("chat")}
              onOpenTasks={() => onChangeView("tasks")}
            />
          )}
          <button
            type="button"
            onClick={onToggleSidebar}
            title="收起侧边栏"
            aria-label="收起侧边栏"
            className="grid size-7 cursor-pointer place-items-center rounded-md text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-foreground"
          >
            <PanelLeft className="size-4" />
          </button>
        </div>
      </div>

      {/* 固定 6 个一级导航（与截图一字不差） */}
      <nav aria-label="主导航" className="space-y-0.5 pb-2.5">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = activeView === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                if (item.id === "chat" && activeView === "chat" && activeWorkspaceId) {
                  onCreateSession(activeWorkspaceId);
                  return;
                }
                onChangeView(item.id);
              }}
              className={`flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-[13.5px] transition-colors ${
                active
                  ? "bg-sidebar-accent font-medium text-sidebar-accent-foreground"
                  : "text-foreground/85 hover:bg-sidebar-accent/60 hover:text-foreground"
              }`}
            >
              <Icon className="size-4 shrink-0 text-muted-foreground" />
              <span className="truncate">{item.label}</span>
            </button>
          );
        })}
      </nav>

      {/* 最近对话列表（对齐截图） */}
      <div className="min-h-0 flex-1 overflow-y-auto pr-0.5">
        <div className="flex items-center justify-between px-2 pt-2 pb-1.5">
          <span className="text-[11.5px] font-medium text-muted-foreground">最近</span>
          {activeWorkspaceId && (
            <button
              type="button"
              onClick={() => onCreateSession(activeWorkspaceId)}
              title="新建对话"
              aria-label="新建对话"
              className="grid size-5 cursor-pointer place-items-center rounded-md text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-foreground"
            >
              <Plus className="size-3.5" />
            </button>
          )}
        </div>

        <div className="space-y-0.5">
          {sessions.map((ses) => {
            const active = activeView === "chat" && ses.id === selectedSessionId;
            const running = ses.id === activeRunSessionId;
            return (
              <button
                key={ses.id}
                type="button"
                onClick={() => {
                  if (activeWorkspaceId) onSelectSession(activeWorkspaceId, ses.id);
                  onChangeView("chat");
                }}
                className={`flex w-full cursor-pointer items-center gap-1.5 rounded-lg px-2 py-1.5 text-left text-[13px] transition-colors ${
                  active
                    ? "bg-sidebar-accent font-medium text-sidebar-accent-foreground"
                    : "text-foreground/80 hover:bg-sidebar-accent/60 hover:text-foreground"
                }`}
              >
                <span className="min-w-0 flex-1 truncate">{ses.title}</span>
                {running ? (
                  <Loader2 className="size-3.5 shrink-0 animate-spin text-tide" />
                ) : active ? (
                  <CheckCircle2 className="size-3.5 shrink-0 text-[var(--status-ok-fg)]" />
                ) : null}
              </button>
            );
          })}
          {sessions.length === 0 && (
            <p className="px-2 py-1.5 text-xs text-muted-foreground/80">还没有对话</p>
          )}
        </div>
      </div>

      {/* Orca 同款自动更新轻提示卡片（下载进度 / 一键重启更新 / macOS 未签名降级下载） */}
      {showUpdateBanner && updateStatus && (
        <div className="mb-2 rounded-xl border border-border bg-card p-2.5 shadow-xs">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="text-xs font-semibold text-foreground">
                {updateStatus.stage === "downloaded"
                  ? `新版本 v${updateStatus.latestVersion} 已就绪`
                  : updateStatus.stage === "downloading"
                    ? `正在下载 v${updateStatus.latestVersion}`
                    : `发现新版本 v${updateStatus.latestVersion}`}
              </div>
              {updateStatus.stage === "downloading" && (
                <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-muted">
                  <div
                    className="h-full rounded-full bg-primary transition-all"
                    style={{ width: `${updateStatus.progress ?? 0}%` }}
                  />
                </div>
              )}
              {updateStatus.stage === "error" && updateStatus.error && (
                <div className="mt-1 text-[11px] leading-snug text-muted-foreground">
                  {updateStatus.error}
                </div>
              )}
            </div>
            {updateStatus.stage !== "downloading" && (
              <button
                type="button"
                onClick={() => setUpdateBannerDismissedVersion(updateStatus.latestVersion)}
                title="稍后提醒"
                className="shrink-0 cursor-pointer rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                <X className="size-3" />
              </button>
            )}
          </div>

          {updateStatus.stage === "downloaded" && (
            <button
              type="button"
              onClick={onInstallUpdate}
              className="mt-2 flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-lg bg-primary px-2.5 py-1.5 text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90"
            >
              <Download className="size-3.5" />
              <span>重启并更新</span>
            </button>
          )}

          {updateStatus.manualDownloadOnly && updateStatus.releaseUrl && (
            <button
              type="button"
              onClick={() => {
                if (updateStatus.releaseUrl) onOpenUpdateReleaseUrl(updateStatus.releaseUrl);
              }}
              className="mt-2 flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-accent"
            >
              <ExternalLink className="size-3.5" />
              <span>前往 GitHub 下载</span>
            </button>
          )}
        </div>
      )}

      {/* 底部个人区（对齐截图：圆形头像 + 邮箱 + 额度 %） */}
      <div className="mt-2 border-t border-sidebar-border pt-2">
        {!cloudSignedIn ? (
          <button
            type="button"
            onClick={onOpenLogin}
            className="flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-1.5 py-1.5 text-left transition-colors hover:bg-sidebar-accent"
          >
            <span className="grid size-6 shrink-0 place-items-center rounded-full bg-foreground/80 text-[11px] font-semibold text-background">
              L
            </span>
            <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-foreground">
              登录 Lumi
            </span>
          </button>
        ) : (
          <Popover open={profileOpen} onOpenChange={setProfileOpen}>
            <PopoverTrigger asChild>
              <button
                type="button"
                className="flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-1.5 py-1.5 text-left transition-colors hover:bg-sidebar-accent"
              >
                <span className="grid size-6 shrink-0 place-items-center rounded-full bg-foreground/80 text-[11px] font-semibold text-background">
                  {initial}
                </span>
                <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-foreground">
                  {displayName}
                </span>
                {quota?.configured && !quota.unlimited && (
                  <span
                    className={`shrink-0 text-[11px] tabular-nums ${
                      quota.exhausted
                        ? "font-medium text-[var(--status-err-fg)]"
                        : quota.usagePct >= 80
                          ? "font-medium text-[var(--status-warn-fg)]"
                          : "text-muted-foreground"
                    }`}
                  >
                    {quota.exhausted ? "额度已用完" : `额度 ${Math.min(100, quota.usagePct)}%`}
                  </span>
                )}
              </button>
            </PopoverTrigger>
            <PopoverContent align="start" side="top" sideOffset={8} className="w-64 space-y-3 p-3">
              {quota?.configured && !quota.unlimited && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-muted-foreground">本月任务额度</span>
                    <span className="font-mono font-medium tabular-nums text-foreground">
                      {Math.min(100, quota.usagePct)}%
                    </span>
                  </div>
                  <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                    <div
                      className="h-full rounded-full bg-foreground transition-all"
                      style={{ width: `${Math.min(100, Math.max(0, quota.usagePct))}%` }}
                    />
                  </div>
                  {formatQuotaResetLabel(quota.resetsAt) && (
                    <div className="text-[11px] text-muted-foreground">
                      预计 {formatQuotaResetLabel(quota.resetsAt)} 重置
                    </div>
                  )}
                </div>
              )}

              <div className="space-y-1.5">
                <div className="text-[11px] text-muted-foreground">外观</div>
                <div className="grid grid-cols-2 gap-0.5 rounded-lg bg-muted p-0.5 text-xs">
                  {(
                    [
                      { id: "light", label: "浅色" },
                      { id: "dark", label: "深色" },
                    ] as const
                  ).map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => onChangeTheme(m.id)}
                      className={`cursor-pointer rounded-md py-1 transition-colors ${
                        theme === m.id
                          ? "bg-card font-medium text-foreground shadow-2xs"
                          : "text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-0.5 border-t border-border pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setProfileOpen(false);
                    onOpenWorkspaceSettings();
                  }}
                  className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-xs text-foreground hover:bg-muted"
                >
                  <Settings className="size-3.5 text-muted-foreground" />
                  空间设置
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setProfileOpen(false);
                    onOpenRuntimeWizard();
                  }}
                  className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-xs text-foreground hover:bg-muted"
                >
                  <Compass className="size-3.5 text-muted-foreground" />
                  切换运行时
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setProfileOpen(false);
                    onOpenLocalSettings();
                  }}
                  className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-xs text-foreground hover:bg-muted"
                >
                  <Settings className="size-3.5 text-muted-foreground" />
                  本机模型配置
                </button>
                <button
                  type="button"
                  disabled={
                    updateStatus?.stage === "checking" || updateStatus?.stage === "downloading"
                  }
                  onClick={() => {
                    if (updateStatus?.stage === "downloaded") {
                      setProfileOpen(false);
                      onInstallUpdate();
                    } else {
                      onCheckForUpdates();
                    }
                  }}
                  className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1.5 text-xs text-foreground hover:bg-muted disabled:opacity-60"
                >
                  <span className="flex items-center gap-2">
                    <RefreshCw
                      className={`size-3.5 text-muted-foreground ${
                        updateStatus?.stage === "checking" ? "animate-spin" : ""
                      }`}
                    />
                    <span>
                      {updateStatus?.stage === "downloaded"
                        ? "重启并更新"
                        : updateStatus?.stage === "checking"
                          ? "检查更新中…"
                          : updateStatus?.stage === "downloading"
                            ? `下载更新 ${updateStatus.progress ?? 0}%`
                            : "检查更新"}
                    </span>
                  </span>
                  {updateStatus?.currentVersion && (
                    <span className="font-mono text-[10.5px] text-muted-foreground">
                      v{updateStatus.currentVersion}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setProfileOpen(false);
                    onSignOut();
                  }}
                  className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                >
                  <LogOut className="size-3.5" />
                  <span>退出登录</span>
                </button>
              </div>
            </PopoverContent>
          </Popover>
        )}
      </div>
    </aside>
  );
}
