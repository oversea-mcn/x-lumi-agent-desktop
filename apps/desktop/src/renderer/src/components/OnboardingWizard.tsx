import type { EngineKind, ExecutionTarget } from "@lumi-desktop/shared";
import {
  ArrowRight,
  Check,
  CheckCircle2,
  Cpu,
  FolderOpen,
  LogOut,
  RefreshCw,
  Terminal,
  Users,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";
import type { DaemonHealth, HostStatusInfo, LumiCloudAccount } from "../lib/daemon.ts";
import { LumiLogo } from "./LumiLogo.tsx";

interface OnboardingWizardProps {
  open: boolean;
  isWin: boolean;
  initialStep?: 1 | 2 | 3;
  health: DaemonHealth | null;
  hostStatus: HostStatusInfo | null;
  switchingHost: boolean;
  lumiAccount: LumiCloudAccount | null;
  selectedEngine: EngineKind;
  executionTarget: ExecutionTarget;
  wslDistro: string | null;
  hasAnyWorkspace: boolean;
  onGoogleSignIn: (
    siteOrigin: string,
  ) => Promise<{ ok: boolean; cancelled?: boolean; error?: string }>;
  onSendEmailCode: (
    email: string,
    siteOrigin: string,
  ) => Promise<{ ok: boolean; mode?: "login" | "signup"; error?: string }>;
  onVerifyEmailCode: (
    email: string,
    code: string,
    siteOrigin: string,
  ) => Promise<{ ok: boolean; error?: string }>;
  onSignOut: () => Promise<void>;
  onSyncAccount: () => Promise<void>;
  onSelectEngine: (engine: EngineKind) => void;
  onSelectExecutionTarget: (target: ExecutionTarget, distro?: string | null) => void;
  onCreateWorkspace: (payload: {
    name: string;
    brandTag: string;
    rootDir: string;
    defaultEngine: EngineKind;
  }) => Promise<void>;
  onPickDirectory: () => Promise<string | null>;
  onFinish: () => void;
}

function GoogleIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-4 w-4 shrink-0" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M23.49 12.27c0-.79-.07-1.54-.2-2.27H12v4.51h6.47a5.54 5.54 0 0 1-2.4 3.63v3h3.88c2.27-2.09 3.54-5.17 3.54-8.87Z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3c-1.08.72-2.45 1.15-4.05 1.15-3.12 0-5.77-2.11-6.72-4.95H1.29v3.09A12 12 0 0 0 12 24Z"
      />
      <path
        fill="#FBBC05"
        d="M5.28 14.29A7.18 7.18 0 0 1 4.9 12c0-.79.14-1.56.38-2.29V6.62H1.29A12 12 0 0 0 0 12c0 1.94.46 3.77 1.29 5.38l3.99-3.09Z"
      />
      <path
        fill="#EA4335"
        d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0A12 12 0 0 0 1.29 6.62l3.99 3.09c.95-2.84 3.6-4.96 6.72-4.96Z"
      />
    </svg>
  );
}

const RUNTIME_DESCRIPTIONS: Record<
  EngineKind,
  { title: string; subtitle: string; badge?: string }
> = {
  pi: {
    title: "Lumi 运行时",
    subtitle: "Pi SDK · DeepSeek 4.1 Flash",
    badge: "默认",
  },
  "acp-claude": {
    title: "Claude Code",
    subtitle: "本机订阅",
  },
  "acp-codex": {
    title: "Codex",
    subtitle: "本机订阅",
  },
  "acp-antigravity": {
    title: "Antigravity（反重力）",
    subtitle: "本机订阅",
  },
  "acp-gemini": {
    title: "Gemini CLI",
    subtitle: "本机订阅",
  },
};

export function OnboardingWizard({
  open,
  isWin,
  initialStep = 1,
  health,
  hostStatus,
  switchingHost,
  lumiAccount,
  selectedEngine,
  executionTarget,
  wslDistro,
  hasAnyWorkspace,
  onGoogleSignIn,
  onSendEmailCode,
  onVerifyEmailCode,
  onSignOut,
  onSyncAccount,
  onSelectEngine,
  onSelectExecutionTarget,
  onCreateWorkspace,
  onPickDirectory,
  onFinish,
}: OnboardingWizardProps) {
  const [step, setStep] = useState<1 | 2 | 3>(initialStep);
  const [siteOrigin, setSiteOrigin] = useState("https://www.solomcn.com");
  const [signingIn, setSigningIn] = useState(false);
  const [email, setEmail] = useState("");
  const [emailCode, setEmailCode] = useState("");
  const [codeSent, setCodeSent] = useState(false);
  const [sendingCode, setSendingCode] = useState(false);
  const [verifyingCode, setVerifyingCode] = useState(false);
  const [cooldown, setCooldown] = useState(0);
  const [syncing, setSyncing] = useState(false);
  const [chosenEngine, setChosenEngine] = useState<EngineKind>(selectedEngine);
  const [stepError, setStepError] = useState<string | null>(null);

  const [wsName, setWsName] = useState("");
  const [wsDir, setWsDir] = useState("");
  const [creatingWs, setCreatingWs] = useState(false);

  useEffect(() => {
    if (open) {
      setStep(initialStep);
      setChosenEngine(selectedEngine);
      setStepError(null);
    }
  }, [open, initialStep, selectedEngine]);

  useEffect(() => {
    if (cooldown <= 0) return;
    const t = window.setInterval(() => {
      setCooldown((c) => (c > 1 ? c - 1 : 0));
    }, 1000);
    return () => window.clearInterval(t);
  }, [cooldown]);

  if (!open) return null;

  const isSignedIn = Boolean(lumiAccount?.signedIn && lumiAccount.user);
  const cliMap = new Map((health?.cliEngines ?? []).map((c) => [c.kind, c]));

  const handleGoogleClick = async () => {
    setStepError(null);
    setSigningIn(true);
    try {
      const res = await onGoogleSignIn(siteOrigin);
      if (res.ok) {
        setStep(2);
      } else if (!res.cancelled) {
        setStepError(res.error ?? "Google 登录失败");
      }
    } catch (err) {
      setStepError(err instanceof Error ? err.message : "Google 登录失败");
    } finally {
      setSigningIn(false);
    }
  };

  const handleSendEmailCode = async () => {
    const trimmed = email.trim();
    if (!trimmed) {
      setStepError("请输入邮箱");
      return;
    }
    setStepError(null);
    setSendingCode(true);
    try {
      const res = await onSendEmailCode(trimmed, siteOrigin);
      if (res.ok) {
        setCodeSent(true);
        setCooldown(60);
      } else {
        setStepError(res.error ?? "发送验证码失败");
      }
    } catch (err) {
      setStepError(err instanceof Error ? err.message : "发送验证码失败");
    } finally {
      setSendingCode(false);
    }
  };

  const handleVerifyEmailCode = async () => {
    const trimmedEmail = email.trim();
    const trimmedCode = emailCode.trim();
    if (!trimmedEmail || !trimmedCode) {
      setStepError("请输入邮箱和验证码");
      return;
    }
    setStepError(null);
    setVerifyingCode(true);
    try {
      const res = await onVerifyEmailCode(trimmedEmail, trimmedCode, siteOrigin);
      if (res.ok) {
        setEmailCode("");
        setCodeSent(false);
        setStep(2);
      } else {
        setStepError(res.error ?? "验证码无效");
      }
    } catch (err) {
      setStepError(err instanceof Error ? err.message : "登录失败");
    } finally {
      setVerifyingCode(false);
    }
  };

  const handleManualSync = async () => {
    setStepError(null);
    setSyncing(true);
    try {
      await onSyncAccount();
    } catch (err) {
      setStepError(err instanceof Error ? err.message : "同步失败");
    } finally {
      setSyncing(false);
    }
  };

  const handleStep2Continue = async () => {
    setStepError(null);
    if (wsName.trim() && wsDir.trim()) {
      setCreatingWs(true);
      try {
        await onCreateWorkspace({
          name: wsName.trim(),
          brandTag: "",
          rootDir: wsDir.trim(),
          defaultEngine: chosenEngine,
        });
        setWsName("");
        setWsDir("");
      } catch (err) {
        setStepError(err instanceof Error ? err.message : "创建工作区失败");
        setCreatingWs(false);
        return;
      } finally {
        setCreatingWs(false);
      }
    }
    setStep(3);
  };

  const handleFinishWithRuntime = () => {
    onSelectEngine(chosenEngine);
    onFinish();
  };

  const runtimeOrder: EngineKind[] = [
    "pi",
    "acp-claude",
    "acp-codex",
    "acp-antigravity",
    "acp-gemini",
  ];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-md">
      <div className="flex w-full max-w-[660px] flex-col overflow-hidden rounded-2xl border border-border bg-popover shadow-2xl">
        {/* 顶部标题 */}
        <div className="flex items-center justify-between border-b border-border px-6 py-4">
          <div className="flex items-center gap-2.5">
            <LumiLogo size="sm" />
            <h2 className="text-[15px] font-semibold text-ink">开始使用 Lumi</h2>
          </div>
          <button
            type="button"
            onClick={onFinish}
            title="稍后配置"
            className="rounded-md p-1.5 text-ink-muted hover:bg-accent hover:text-ink"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* 3 步指示条 */}
        <div className="grid grid-cols-3 border-b border-border bg-sidebar/60 px-6 py-2.5 text-[12px]">
          {[
            { num: 1 as const, label: "1. 登录 Lumi" },
            { num: 2 as const, label: "2. 同步账号" },
            { num: 3 as const, label: "3. 选择运行时" },
          ].map((item) => {
            const done = step > item.num;
            const current = step === item.num;
            return (
              <button
                key={item.num}
                type="button"
                onClick={() => setStep(item.num)}
                className={`flex items-center gap-1.5 font-medium transition ${
                  current ? "text-ink" : done ? "text-tide" : "text-ink-faint"
                }`}
              >
                <span
                  className={`flex h-4 w-4 items-center justify-center rounded-full text-[10px] ${
                    done
                      ? "bg-tide text-black"
                      : current
                        ? "bg-primary text-primary-foreground"
                        : "bg-secondary text-ink-faint"
                  }`}
                >
                  {done ? <Check className="h-2.5 w-2.5" /> : item.num}
                </span>
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>

        {/* 内容区 */}
        <div className="max-h-[62vh] overflow-y-auto px-6 py-6">
          {/* Step 1: Google 注册 / 登录 */}
          {step === 1 && (
            <div className="mx-auto max-w-md space-y-5 py-2 text-center">
              <LumiLogo size="lg" className="mx-auto" />

              <h3 className="text-lg font-semibold text-ink">登录 Lumi</h3>

              {isSignedIn && lumiAccount?.user ? (
                <div className="space-y-3 rounded-xl border border-tide/40 bg-tide/10 p-4 text-left">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                      <span className="flex h-9 w-9 items-center justify-center rounded-full bg-harbor text-sm font-semibold text-white">
                        {(lumiAccount.user.email[0] ?? "L").toUpperCase()}
                      </span>
                      <div>
                        <div className="text-sm font-semibold text-ink">
                          {lumiAccount.user.tenantName}
                        </div>
                        <div className="text-xs text-ink-muted">{lumiAccount.user.email}</div>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => void onSignOut()}
                      className="flex items-center gap-1 rounded-lg border border-border bg-card px-2.5 py-1 text-[11px] text-ink-muted hover:text-ink"
                    >
                      <LogOut className="h-3 w-3" />
                      切换账号
                    </button>
                  </div>
                </div>
              ) : (
                <div className="space-y-4 text-left">
                  <div className="flex gap-2">
                    <button
                      type="button"
                      disabled={signingIn}
                      onClick={() => void handleGoogleClick()}
                      className="flex flex-1 items-center justify-center gap-2.5 rounded-xl bg-white px-4 py-2.5 text-sm font-semibold text-[#18191c] shadow-sm transition hover:bg-neutral-100 disabled:opacity-60"
                    >
                      <GoogleIcon />
                      <span>{signingIn ? "请在浏览器完成登录..." : "使用 Google 账号继续"}</span>
                    </button>
                    {signingIn && (
                      <button
                        type="button"
                        onClick={() => void window.lumiDesktop?.cancelGoogleSignIn()}
                        className="rounded-xl border border-border bg-secondary px-3 text-xs text-ink-muted hover:text-ink"
                      >
                        取消
                      </button>
                    )}
                  </div>

                  <div className="flex items-center gap-3 text-[11px] text-ink-faint">
                    <div className="h-px flex-1 bg-border" />
                    <span>或邮箱登录</span>
                    <div className="h-px flex-1 bg-border" />
                  </div>

                  <div className="space-y-2.5">
                    <div className="flex gap-2">
                      <input
                        type="email"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && !codeSent) {
                            e.preventDefault();
                            void handleSendEmailCode();
                          }
                        }}
                        placeholder="输入邮箱地址"
                        className="flex-1 rounded-xl border border-input bg-background px-3.5 py-2.5 text-xs text-ink outline-none focus:border-ring"
                      />
                      <button
                        type="button"
                        disabled={sendingCode || cooldown > 0 || !email.trim()}
                        onClick={() => void handleSendEmailCode()}
                        className="shrink-0 rounded-xl border border-border bg-secondary px-3.5 py-2.5 text-xs font-medium text-ink transition hover:bg-accent disabled:opacity-45"
                      >
                        {sendingCode
                          ? "发送中..."
                          : cooldown > 0
                            ? `${cooldown}s`
                            : codeSent
                              ? "重发"
                              : "发验证码"}
                      </button>
                    </div>

                    {codeSent && (
                      <div className="flex gap-2">
                        <input
                          type="text"
                          inputMode="numeric"
                          maxLength={8}
                          value={emailCode}
                          onChange={(e) => setEmailCode(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              void handleVerifyEmailCode();
                            }
                          }}
                          placeholder="输入 6 位验证码"
                          className="flex-1 rounded-xl border border-input bg-background px-3.5 py-2.5 font-mono text-xs tracking-widest text-ink outline-none focus:border-ring"
                        />
                        <button
                          type="button"
                          disabled={verifyingCode || !emailCode.trim()}
                          onClick={() => void handleVerifyEmailCode()}
                          className="shrink-0 rounded-xl bg-primary px-4 py-2.5 text-xs font-semibold text-primary-foreground hover:opacity-90 disabled:opacity-45"
                        >
                          {verifyingCode ? "验证中..." : "邮箱登录"}
                        </button>
                      </div>
                    )}
                  </div>

                  {(import.meta.env.DEV ||
                    window.localStorage.getItem("lumi.dev.show_staging") === "1") && (
                    <div className="flex items-center justify-center gap-2 pt-1 text-[11px] text-ink-faint">
                      <button
                        type="button"
                        onClick={() => setSiteOrigin("https://www.solomcn.com")}
                        className={
                          siteOrigin === "https://www.solomcn.com"
                            ? "font-medium text-ink underline"
                            : "hover:text-ink-muted"
                        }
                      >
                        正式版
                      </button>
                      <span>·</span>
                      <button
                        type="button"
                        onClick={() => setSiteOrigin("https://staging.solomcn.com")}
                        className={
                          siteOrigin === "https://staging.solomcn.com"
                            ? "font-medium text-ink underline"
                            : "hover:text-ink-muted"
                        }
                      >
                        测试版
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Step 2: 同步 Lumi 账号 + 绑定本地素材目录 */}
          {step === 2 && (
            <div className="space-y-4">
              <div className="flex items-center justify-between rounded-xl border border-border bg-card p-4">
                <div className="flex items-center gap-3">
                  <Users
                    className={`h-5 w-5 ${isSignedIn ? "text-emerald-400" : "text-ink-faint"}`}
                  />
                  <div>
                    <div className="text-[13px] font-semibold text-ink">
                      {isSignedIn && lumiAccount?.user
                        ? `${lumiAccount.user.tenantName} · ${lumiAccount.user.email}`
                        : "未登录 Lumi 账号"}
                    </div>
                    {isSignedIn && (
                      <div className="mt-0.5 text-[11.5px] text-ink-muted">
                        {lumiAccount?.connections.length ?? 0} 个社媒账号 ·{" "}
                        {lumiAccount?.workspaces.length ?? 0} 个云端空间
                      </div>
                    )}
                  </div>
                </div>
                {isSignedIn && (
                  <button
                    type="button"
                    disabled={syncing}
                    onClick={() => void handleManualSync()}
                    className="flex items-center gap-1 rounded-lg border border-border bg-secondary px-2.5 py-1.5 text-xs text-ink hover:bg-accent"
                  >
                    <RefreshCw className={`h-3 w-3 ${syncing ? "animate-spin" : ""}`} />
                    重新同步
                  </button>
                )}
              </div>

              {isSignedIn && (lumiAccount?.connections.length ?? 0) > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {lumiAccount?.connections.map((conn) => (
                    <span
                      key={conn.id}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-2.5 py-1 text-xs text-ink"
                    >
                      <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                      <span className="font-mono text-[10.5px] uppercase text-ink-muted">
                        {conn.platform}
                      </span>
                      <span>{conn.displayName}</span>
                    </span>
                  ))}
                </div>
              )}

              <div className="space-y-3 rounded-xl border border-border bg-card p-4 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-ink">绑定本地视频素材文件夹</span>
                  {hasAnyWorkspace && (
                    <span className="inline-flex items-center gap-1 text-[11px] text-emerald-400">
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      已有本地工作区（可跳过）
                    </span>
                  )}
                </div>
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                  <input
                    value={wsName}
                    onChange={(e) => setWsName(e.target.value)}
                    placeholder="品牌名称（如：北美主号）"
                    className="rounded-lg border border-input bg-background px-3 py-2 text-xs text-ink outline-none focus:border-ring"
                  />
                  <div className="flex gap-2 sm:col-span-2">
                    <input
                      value={wsDir}
                      onChange={(e) => setWsDir(e.target.value)}
                      placeholder={
                        isWin ? "选择电脑里放视频素材的目录" : "/Users/you/Movies/BrandA"
                      }
                      className="flex-1 rounded-lg border border-input bg-background px-3 py-2 font-mono text-xs text-ink outline-none focus:border-ring"
                    />
                    {window.lumiDesktop && (
                      <button
                        type="button"
                        onClick={() => {
                          void onPickDirectory().then((p) => {
                            if (p) setWsDir(p);
                          });
                        }}
                        className="flex items-center gap-1 rounded-lg border border-border bg-secondary px-3 py-2 text-xs font-medium text-ink hover:bg-accent"
                      >
                        <FolderOpen className="h-3.5 w-3.5" />
                        浏览
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Step 3: 选择运行环境 + 运行时 */}
          {step === 3 && (
            <div className="space-y-3">
              {isWin && (
                <div className="flex items-center justify-between gap-2 rounded-xl border border-border bg-card p-2">
                  <div className="grid flex-1 grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      disabled={switchingHost}
                      onClick={() => onSelectExecutionTarget("local", wslDistro)}
                      className={`rounded-lg px-3 py-1.5 text-xs font-medium transition disabled:opacity-50 ${
                        executionTarget === "local"
                          ? "bg-surface-elevated text-ink shadow-xs ring-1 ring-border"
                          : "text-ink-muted hover:text-ink"
                      }`}
                    >
                      Windows
                    </button>
                    <button
                      type="button"
                      disabled={
                        switchingHost || !(hostStatus?.wsl.available || health?.wsl?.available)
                      }
                      onClick={() =>
                        onSelectExecutionTarget(
                          "wsl",
                          wslDistro ??
                            hostStatus?.wsl.defaultDistro ??
                            health?.wsl?.defaultDistro ??
                            null,
                        )
                      }
                      className={`rounded-lg px-3 py-1.5 text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-40 ${
                        executionTarget === "wsl"
                          ? "bg-surface-elevated text-ink shadow-xs ring-1 ring-border"
                          : "text-ink-muted hover:text-ink"
                      }`}
                    >
                      {switchingHost && executionTarget !== "wsl"
                        ? "正在启动 WSL..."
                        : hostStatus?.wsl.available || health?.wsl?.available
                          ? `WSL (${wslDistro ?? hostStatus?.wsl.defaultDistro ?? health?.wsl?.defaultDistro ?? "Ubuntu"})`
                          : "WSL（未安装）"}
                    </button>
                  </div>

                  {executionTarget === "wsl" && (hostStatus?.wsl.distros.length ?? 0) > 1 && (
                    <select
                      value={wslDistro ?? hostStatus?.wsl.defaultDistro ?? ""}
                      onChange={(e) => onSelectExecutionTarget("wsl", e.target.value)}
                      className="rounded-lg border border-input bg-background px-2 py-1.5 text-xs text-ink outline-none"
                    >
                      {hostStatus?.wsl.distros.map((d) => (
                        <option key={d} value={d}>
                          {d}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
              )}

              <div className="space-y-2">
                {runtimeOrder.map((kind) => {
                  const meta = RUNTIME_DESCRIPTIONS[kind];
                  const cli = kind === "pi" ? null : cliMap.get(kind);
                  const available = kind === "pi" ? true : Boolean(cli?.available);
                  const selected = chosenEngine === kind;
                  const subtitle =
                    kind === "pi"
                      ? meta.subtitle
                      : executionTarget === "wsl"
                        ? `WSL · ${wslDistro ?? hostStatus?.wsl.defaultDistro ?? "Ubuntu"}`
                        : isWin
                          ? "Windows 本机"
                          : "本机订阅";

                  return (
                    <button
                      key={kind}
                      type="button"
                      disabled={!available}
                      onClick={() => setChosenEngine(kind)}
                      className={`flex w-full items-center justify-between gap-3 rounded-xl border px-4 py-3 text-left transition disabled:cursor-not-allowed disabled:opacity-45 ${
                        selected
                          ? "border-tide bg-tide/10 ring-1 ring-tide/40"
                          : "border-border bg-card hover:bg-surface-elevated/70"
                      }`}
                    >
                      <div className="flex items-start gap-3">
                        <span
                          className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${
                            selected ? "bg-tide/20 text-tide" : "bg-secondary text-ink-muted"
                          }`}
                        >
                          {kind === "pi" ? (
                            <Cpu className="h-4 w-4" />
                          ) : (
                            <Terminal className="h-4 w-4" />
                          )}
                        </span>
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="text-[13.5px] font-semibold text-ink">
                              {meta.title}
                            </span>
                            {meta.badge && (
                              <span className="rounded-full bg-harbor/18 px-2 py-0.5 text-[10px] font-medium text-harbor">
                                {meta.badge}
                              </span>
                            )}
                          </div>
                          <p className="mt-0.5 text-[11.5px] text-ink-muted">{subtitle}</p>
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-2">
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10.5px] font-medium ${
                            available
                              ? "bg-[var(--status-ok-bg)] text-[var(--status-ok-fg)]"
                              : "bg-secondary text-ink-faint"
                          }`}
                        >
                          {kind === "pi" ? "已就绪" : available ? "已安装" : "未安装"}
                        </span>
                        <span
                          className={`flex h-4 w-4 items-center justify-center rounded-full border ${
                            selected
                              ? "border-tide bg-tide text-black"
                              : "border-ink-faint/40 text-transparent"
                          }`}
                        >
                          <Check className="h-2.5 w-2.5" />
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {stepError && (
            <div className="mt-4 rounded-lg bg-[var(--status-err-bg)] px-3 py-2 text-xs text-[var(--status-err-fg)]">
              {stepError}
            </div>
          )}
        </div>

        {/* 底部导航栏 */}
        <div className="flex items-center justify-between border-t border-border bg-sidebar/50 px-6 py-3.5">
          <div>
            {step > 1 ? (
              <button
                type="button"
                onClick={() => setStep((s) => (s === 3 ? 2 : 1))}
                className="rounded-lg border border-border px-3.5 py-1.5 text-xs font-medium text-ink-muted hover:bg-accent hover:text-ink"
              >
                上一步
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setStep(2)}
                className="text-xs text-ink-muted hover:text-ink"
              >
                跳过登录
              </button>
            )}
          </div>

          <div className="flex items-center gap-2">
            {step === 1 && isSignedIn && (
              <button
                type="button"
                onClick={() => setStep(2)}
                className="flex items-center gap-1.5 rounded-lg bg-primary px-4 py-1.5 text-xs font-semibold text-primary-foreground hover:opacity-90"
              >
                下一步
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            )}
            {step === 2 && (
              <button
                type="button"
                disabled={creatingWs}
                onClick={() => void handleStep2Continue()}
                className="flex items-center gap-1.5 rounded-lg bg-primary px-4 py-1.5 text-xs font-semibold text-primary-foreground hover:opacity-90 disabled:opacity-50"
              >
                {creatingWs ? "创建目录中..." : "下一步：选择运行时"}
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            )}
            {step === 3 && (
              <button
                type="button"
                onClick={handleFinishWithRuntime}
                className="flex items-center gap-1.5 rounded-lg bg-primary px-4 py-1.5 text-xs font-semibold text-primary-foreground hover:opacity-90"
              >
                进入 Lumi 工作台
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
