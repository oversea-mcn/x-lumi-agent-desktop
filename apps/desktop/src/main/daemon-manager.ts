import { type ChildProcess, execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { app } from "electron";

const execFileAsync = promisify(execFile);

export type HostTarget = "local" | "wsl";

export interface HostStatus {
  activeTarget: HostTarget;
  activeDistro: string | null;
  activeDaemonUrl: string;
  localDaemonUrl: string;
  wslDaemonUrl: string | null;
  localReady: boolean;
  wsl: {
    available: boolean;
    distros: string[];
    defaultDistro: string | null;
    ready: boolean;
  };
}

const LOCAL_DAEMON_PORT = Number.parseInt(process.env.LUMI_DAEMON_PORT ?? "18700", 10);
const WSL_DAEMON_PORT = Number.parseInt(process.env.LUMI_WSL_DAEMON_PORT ?? "18710", 10);

function wslExeBinary(): string {
  const systemRoot = process.env.SystemRoot ?? "C:\\Windows";
  const candidate = join(systemRoot, "System32", "wsl.exe");
  return existsSync(candidate) ? candidate : "wsl.exe";
}

function decodeWslOutput(bytes: Buffer): string {
  return bytes.includes(0) ? bytes.toString("utf16le") : bytes.toString("utf8");
}

function windowsPathToWsl(winPath: string): string {
  const match = /^([a-zA-Z]):[\\/](.*)$/.exec(winPath.trim());
  if (!match?.[1]) return winPath.replace(/\\/g, "/");
  return `/mnt/${match[1].toLowerCase()}/${(match[2] ?? "").replace(/\\/g, "/")}`;
}

async function resolveWindowsProxyUrl(): Promise<string | undefined> {
  const fromEnv =
    process.env.HTTPS_PROXY ||
    process.env.HTTP_PROXY ||
    process.env.https_proxy ||
    process.env.http_proxy;
  if (fromEnv?.trim()) return fromEnv.trim();
  if (process.platform !== "win32") return undefined;

  try {
    const { stdout } = await execFileAsync(
      "reg.exe",
      ["query", "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings"],
      { timeout: 2000, windowsHide: true },
    );
    if (!/ProxyEnable\s+REG_DWORD\s+0x1/i.test(stdout)) return undefined;
    const raw = /ProxyServer\s+REG_SZ\s+([^\r\n]+)/i.exec(stdout)?.[1]?.trim();
    if (!raw) return undefined;
    const picked = /https=([^;]+)/i.exec(raw)?.[1] ?? /http=([^;]+)/i.exec(raw)?.[1] ?? raw;
    return /^https?:\/\//i.test(picked) ? picked : `http://${picked}`;
  } catch {
    return undefined;
  }
}

async function probeDaemonHealth(
  url: string,
  expectedHostKind?: HostTarget,
): Promise<{ ok: boolean; hostKind?: string; buildId?: string | null; activeRuns?: number }> {
  try {
    let res = await fetch(`${url}/ping`, { signal: AbortSignal.timeout(1500) });
    if (res.status === 404) {
      res = await fetch(`${url}/healthz`, { signal: AbortSignal.timeout(1500) });
    }
    if (!res.ok) return { ok: false };
    const json = (await res.json()) as {
      ok?: boolean;
      hostKind?: string;
      buildId?: string | null;
      activeRuns?: number;
    };
    if (!json.ok) return { ok: false };
    if (expectedHostKind && json.hostKind && json.hostKind !== expectedHostKind) {
      return { ok: false, hostKind: json.hostKind };
    }
    return {
      ok: true,
      hostKind: json.hostKind,
      buildId: json.buildId ?? null,
      activeRuns: typeof json.activeRuns === "number" ? json.activeRuns : 0,
    };
  } catch {
    return { ok: false };
  }
}

export function computeBundleBuildId(bundlePath: string): string | null {
  try {
    if (!existsSync(bundlePath)) return null;
    const hash = createHash("sha256").update(readFileSync(bundlePath)).digest("hex").slice(0, 16);
    return `${app.getVersion()}-${hash}`;
  } catch {
    return null;
  }
}

export interface WslDaemonScriptOptions {
  wslPort: number;
  bundlePathWsl?: string | null;
  skillsDirWsl?: string | null;
  fallbackRepoWsl: string;
  hostProxy?: string | null;
  buildId?: string | null;
}

/**
 * 生成在 WSL 发行版内部执行的 Daemon 启动脚本（纯函数，便于单测）：
 * 1. 先定位 Node 22+ 并配置代理（必须在 `exec` 之前，否则打包版 daemon.mjs 拿不到宿主机代理）；
 * 2. 将 Windows `/mnt/c/...` 下的打包 `daemon.mjs` 与 `skills/` 同步复制到 WSL 原生 ext4 目录
 *    `~/.local/share/lumi-desktop/runtime/` 再运行，避免休眠/升级时 DrvFs 跨文件系统句柄失效；
 * 3. 将 stdout/stderr 重定向到 `~/.local/share/lumi-desktop/daemon.log`（超过 2MB 自动轮转），
 *    彻底杜绝无人消费的 64KB stderr 管道死锁或 SIGPIPE 崩溃。
 */
export function buildWslDaemonScript(opts: WslDaemonScriptOptions): string {
  const b64Bundle = opts.bundlePathWsl
    ? Buffer.from(opts.bundlePathWsl, "utf8").toString("base64")
    : "";
  const b64Skills = opts.skillsDirWsl
    ? Buffer.from(opts.skillsDirWsl, "utf8").toString("base64")
    : "";
  const b64FallbackRepo = Buffer.from(opts.fallbackRepoWsl, "utf8").toString("base64");
  const b64Proxy = opts.hostProxy ? Buffer.from(opts.hostProxy, "utf8").toString("base64") : "";

  const lines: string[] = [
    "set -e",
    'export PATH="$HOME/.local/bin:$HOME/.volta/bin:$HOME/.local/share/pnpm:$PATH:/usr/local/bin"',
    'DATA_DIR="$HOME/.local/share/lumi-desktop"',
    'RUNTIME_DIR="$DATA_DIR/runtime"',
    'LOG_FILE="$DATA_DIR/daemon.log"',
    'mkdir -p "$RUNTIME_DIR"',
    'if [ -f "$LOG_FILE" ] && [ "$(wc -c < "$LOG_FILE" 2>/dev/null || echo 0)" -gt 2097152 ]; then mv -f "$LOG_FILE" "$LOG_FILE.1" 2>/dev/null || : > "$LOG_FILE"; fi',
    'exec >>"$LOG_FILE" 2>&1',
    'NODE_BIN=""',
    'for cand in $(ls -d "$HOME"/.nvm/versions/node/v2[2-9]*/bin/node 2>/dev/null | sort -Vr) "$HOME/.volta/bin/node" "$(command -v node 2>/dev/null || true)"; do',
    '  if [ -n "$cand" ] && [ -x "$cand" ]; then NODE_BIN="$cand"; break; fi',
    "done",
    'if [ -z "$NODE_BIN" ]; then echo "[lumi-wsl] missing node 22+"; exit 1; fi',
    'export PATH="$(dirname "$NODE_BIN"):$PATH"',
    `export LUMI_DAEMON_PORT="${opts.wslPort}"`,
    'export LUMI_DAEMON_HOST="127.0.0.1"',
    ...(opts.buildId ? [`export LUMI_DAEMON_BUILD_ID="${opts.buildId}"`] : []),
  ];

  // 必须在任何 exec 之前注入代理（优先宿主机代理；未设时自动从 WSL 用户登录 Shell 如 ~/.zshrc / ~/.bashrc 继承代理）
  if (b64Proxy) {
    lines.push(
      `HOST_PROXY=$(printf '%s' '${b64Proxy}' | base64 -d)`,
      "LUMI_GW=$(ip route show default 2>/dev/null | awk '{print $3; exit}')",
      'if [ -n "$LUMI_GW" ]; then HOST_PROXY=$(printf "%s" "$HOST_PROXY" | sed -E "s#(https?://)(127\\.0\\.0\\.1|localhost)#\\1$LUMI_GW#"); fi',
      'export HTTP_PROXY="$HOST_PROXY" HTTPS_PROXY="$HOST_PROXY" http_proxy="$HOST_PROXY" https_proxy="$HOST_PROXY" NO_PROXY="localhost,127.0.0.1,::1" no_proxy="localhost,127.0.0.1,::1"',
    );
  } else {
    lines.push(
      'USER_SHELL="$SHELL"',
      'if [ -z "$USER_SHELL" ] || [ ! -x "$USER_SHELL" ]; then USER_SHELL="/bin/bash"; fi',
      'SHELL_PROXY=$(timeout 2 "$USER_SHELL" -ic \'if [ -n "$HTTPS_PROXY" ]; then printf "%s" "$HTTPS_PROXY"; else printf "%s" "$HTTP_PROXY"; fi\' </dev/null 2>/dev/null | tail -n 1 | tr -d "\\r\\n" || true)',
      'if [ -n "$SHELL_PROXY" ]; then',
      "  LUMI_GW=$(ip route show default 2>/dev/null | awk '{print $3; exit}')",
      '  if [ -n "$LUMI_GW" ]; then SHELL_PROXY=$(printf "%s" "$SHELL_PROXY" | sed -E "s#(https?://)(127\\.0\\.0\\.1|localhost)#\\1$LUMI_GW#"); fi',
      '  export HTTP_PROXY="$SHELL_PROXY" HTTPS_PROXY="$SHELL_PROXY" http_proxy="$SHELL_PROXY" https_proxy="$SHELL_PROXY"',
      "fi",
      'export NO_PROXY="localhost,127.0.0.1,::1" no_proxy="localhost,127.0.0.1,::1"',
    );
  }

  // 同步 skills 到 WSL 原生 ext4 目录（仅首次或目录有变更时同步，避免每次冷启动反复跨 9p 拷贝）
  if (b64Skills) {
    lines.push(
      `SRC_SKILLS=$(printf '%s' '${b64Skills}' | base64 -d)`,
      'if [ -d "$SRC_SKILLS" ]; then if [ ! -f "$RUNTIME_DIR/skills/.synced" ] || [ "$SRC_SKILLS" -nt "$RUNTIME_DIR/skills/.synced" ]; then rm -rf "$RUNTIME_DIR/skills.tmp" && cp -r "$SRC_SKILLS" "$RUNTIME_DIR/skills.tmp" && touch "$RUNTIME_DIR/skills.tmp/.synced" && rm -rf "$RUNTIME_DIR/skills" && mv "$RUNTIME_DIR/skills.tmp" "$RUNTIME_DIR/skills"; fi; fi',
      'if [ -d "$RUNTIME_DIR/skills" ]; then export LUMI_SKILLS_DIR="$RUNTIME_DIR/skills"; elif [ -d "$SRC_SKILLS" ]; then export LUMI_SKILLS_DIR="$SRC_SKILLS"; fi',
    );
  }

  // 同步打包版 daemon.mjs 到 WSL 原生 ext4 目录再启动，避免跨 /mnt/c 运行句柄失效
  if (b64Bundle) {
    lines.push(
      `SRC_BUNDLE=$(printf '%s' '${b64Bundle}' | base64 -d)`,
      'STAGED_BUNDLE="$RUNTIME_DIR/daemon.mjs"',
      'if [ -f "$SRC_BUNDLE" ]; then if ! cmp -s "$SRC_BUNDLE" "$STAGED_BUNDLE" 2>/dev/null; then cp -f "$SRC_BUNDLE" "$STAGED_BUNDLE.tmp" && mv -f "$STAGED_BUNDLE.tmp" "$STAGED_BUNDLE"; fi; fi',
      'if [ -f "$STAGED_BUNDLE" ]; then cd "$RUNTIME_DIR" && exec "$NODE_BIN" "$STAGED_BUNDLE"; fi',
    );
  }

  lines.push(
    `FALLBACK_REPO=$(printf '%s' '${b64FallbackRepo}' | base64 -d)`,
    'REPO_DIR=""',
    'if [ -d "$HOME/x-lumi-agent-desktop/apps/daemon" ] && [ -d "$HOME/x-lumi-agent-desktop/node_modules/.pnpm" ]; then REPO_DIR="$HOME/x-lumi-agent-desktop"; elif [ -d "$FALLBACK_REPO/apps/daemon" ]; then REPO_DIR="$FALLBACK_REPO"; fi',
    'if [ -z "$REPO_DIR" ]; then echo "[lumi-wsl] missing daemon repo"; exit 1; fi',
    'TSX_CLI=$(ls "$REPO_DIR"/node_modules/.pnpm/tsx@*/node_modules/tsx/dist/cli.mjs 2>/dev/null | head -n1)',
    'if [ -z "$TSX_CLI" ]; then echo "[lumi-wsl] missing tsx"; exit 1; fi',
    'cd "$REPO_DIR/apps/daemon"',
    'exec "$NODE_BIN" "$TSX_CLI" "$REPO_DIR/apps/daemon/src/main.ts"',
  );

  return `${lines.join("\n")}\n`;
}

/**
 * Orca 同款双宿主 Daemon 管理器：
 * 1. 本机 Daemon（Windows / macOS / Linux，默认 18700）：Electron 启动时自动检测并托管。
 * 2. WSL 原生 Daemon（运行在 WSL 发行版内部，监听 18710）：
 *    彻底避开从 Windows 跨界拼 `wsl.exe` 命令行参数；优先直连 WSL2 localhost 转发，
 *    若宿主机禁用了 localhost 转发则自动回退到 Orca 同款 `wsl.exe` TCP stdio 桥；
 *    内置探活看门狗与非预期退出自动拉起 + 凭据重同步。
 */
export class DaemonHostManager {
  private activeTarget: HostTarget = "local";
  private activeDistro: string | null = null;
  private readonly localDaemonUrl =
    process.env.LUMI_DAEMON_URL ?? `http://127.0.0.1:${LOCAL_DAEMON_PORT}`;
  private wslDaemonUrl: string | null = null;
  private wslBridgeServer: Server | null = null;
  private localChild: ChildProcess | null = null;
  private wslChild: ChildProcess | null = null;
  private shuttingDown = false;
  private wslStartingPromise: Promise<void> | null = null;
  private wslEnsurePromise: Promise<boolean> | null = null;
  private activeRecoverPromise: Promise<boolean> | null = null;
  private wslRestartAttempts = 0;
  private wslRestartTimer: ReturnType<typeof setTimeout> | null = null;
  private localRestartTimer: ReturnType<typeof setTimeout> | null = null;
  private watchdogTimer: ReturnType<typeof setInterval> | null = null;
  private lastWslVerifiedAt = 0;
  private readonly onDaemonReady: (daemonUrl: string) => Promise<void>;

  constructor(
    private readonly repoRootDir: string,
    onDaemonReady: (daemonUrl: string) => Promise<void>,
  ) {
    this.onDaemonReady = onDaemonReady;
  }

  getActiveDaemonUrl(): string {
    if (this.activeTarget === "wsl" && this.wslDaemonUrl) {
      return this.wslDaemonUrl;
    }
    return this.localDaemonUrl;
  }

  /**
   * 获取当前活跃 Daemon 地址，并在活跃 WSL Daemon 意外退出时按需自动拉起与重注凭据。
   * 正常在线且托管子进程存活时零延迟直接返回。
   */
  async resolveLiveDaemonUrl(): Promise<string> {
    if (this.activeTarget === "wsl" && this.activeDistro && !this.shuttingDown) {
      const childAlive = Boolean(
        this.wslChild && !this.wslChild.killed && this.wslChild.exitCode === null,
      );
      if (!childAlive) {
        const now = Date.now();
        if (now - this.lastWslVerifiedAt > 15_000) {
          const current = this.wslDaemonUrl ?? `http://127.0.0.1:${WSL_DAEMON_PORT}`;
          if ((await probeDaemonHealth(current, "wsl")).ok) {
            this.lastWslVerifiedAt = now;
          } else {
            await this.ensureActiveDaemon();
            this.lastWslVerifiedAt = Date.now();
          }
        }
      }
    }
    return this.getActiveDaemonUrl();
  }

  /** 确保当前活跃宿主（本机或 WSL）在线并已同步凭据（供看门狗、休眠唤醒与掉线自愈共用）。 */
  async ensureActiveDaemon(): Promise<boolean> {
    if (this.shuttingDown) return false;
    if (this.activeRecoverPromise) return this.activeRecoverPromise;

    const task = (async () => {
      if (this.activeTarget === "wsl" && this.activeDistro && process.platform === "win32") {
        return this.ensureWslDaemon(this.activeDistro);
      }
      return this.ensureLocalDaemon();
    })().finally(() => {
      if (this.activeRecoverPromise === task) this.activeRecoverPromise = null;
    });

    this.activeRecoverPromise = task;
    return task;
  }

  private startWslWatchdog(): void {
    if (this.watchdogTimer || this.shuttingDown) return;
    this.watchdogTimer = setInterval(() => {
      if (this.shuttingDown || this.activeTarget !== "wsl" || !this.activeDistro) {
        this.stopWslWatchdog();
        return;
      }
      const url = this.wslDaemonUrl ?? `http://127.0.0.1:${WSL_DAEMON_PORT}`;
      void probeDaemonHealth(url, "wsl").then((probe) => {
        if (!probe.ok && !this.shuttingDown && this.activeTarget === "wsl") {
          void this.ensureActiveDaemon();
        }
      });
    }, 20_000);
    this.watchdogTimer.unref();
  }

  private stopWslWatchdog(): void {
    if (this.watchdogTimer) {
      clearInterval(this.watchdogTimer);
      this.watchdogTimer = null;
    }
  }

  private scheduleWslRestart(): void {
    if (this.shuttingDown || this.activeTarget !== "wsl" || !this.activeDistro) return;
    if (this.wslRestartTimer) return;
    const delayMs = Math.min(1000 * 2 ** this.wslRestartAttempts, 15_000);
    this.wslRestartAttempts = Math.min(this.wslRestartAttempts + 1, 5);
    this.wslRestartTimer = setTimeout(() => {
      this.wslRestartTimer = null;
      if (!this.shuttingDown && this.activeTarget === "wsl" && this.activeDistro) {
        void this.ensureActiveDaemon();
      }
    }, delayMs);
    this.wslRestartTimer.unref();
  }

  getAllLiveDaemonUrls(): string[] {
    const urls = [this.localDaemonUrl];
    if (this.wslDaemonUrl && !urls.includes(this.wslDaemonUrl)) {
      urls.push(this.wslDaemonUrl);
    }
    return urls;
  }

  async listWslDistros(): Promise<string[]> {
    if (process.platform !== "win32") return [];
    return new Promise((resolvePromise) => {
      const proc = spawn(wslExeBinary(), ["-l", "-q"], {
        stdio: ["ignore", "pipe", "ignore"],
        windowsHide: true,
        env: { ...process.env, WSL_UTF8: "1" },
      });
      const chunks: Buffer[] = [];
      const timer = setTimeout(() => {
        proc.kill();
        resolvePromise([]);
      }, 3000);
      proc.stdout.on("data", (c: Buffer) => chunks.push(c));
      proc.on("error", () => {
        clearTimeout(timer);
        resolvePromise([]);
      });
      proc.on("close", (code) => {
        clearTimeout(timer);
        if (code !== 0) {
          resolvePromise([]);
          return;
        }
        const text = decodeWslOutput(Buffer.concat(chunks));
        const distros = text
          .replace(/\uFEFF/g, "")
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter((s) => s.length > 0 && !/^docker-desktop/i.test(s));
        resolvePromise(distros);
      });
    });
  }

  async getStatus(): Promise<HostStatus> {
    const [localProbe, distros, wslProbe] = await Promise.all([
      probeDaemonHealth(this.localDaemonUrl),
      this.listWslDistros(),
      this.wslDaemonUrl
        ? probeDaemonHealth(this.wslDaemonUrl, "wsl")
        : probeDaemonHealth(`http://127.0.0.1:${WSL_DAEMON_PORT}`, "wsl"),
    ]);

    if (wslProbe.ok && !this.wslDaemonUrl) {
      this.wslDaemonUrl = `http://127.0.0.1:${WSL_DAEMON_PORT}`;
    }

    return {
      activeTarget: this.activeTarget,
      activeDistro: this.activeDistro ?? distros[0] ?? null,
      activeDaemonUrl: this.getActiveDaemonUrl(),
      localDaemonUrl: this.localDaemonUrl,
      wslDaemonUrl: this.wslDaemonUrl,
      localReady: localProbe.ok,
      wsl: {
        available: distros.length > 0,
        distros,
        defaultDistro: distros[0] ?? null,
        ready: wslProbe.ok,
      },
    };
  }

  private resolveLocalTsxCli(): string | null {
    const pnpmDir = join(this.repoRootDir, "node_modules", ".pnpm");
    if (!existsSync(pnpmDir)) return null;
    try {
      const entry = readdirSync(pnpmDir).find((d) => d.startsWith("tsx@"));
      if (!entry) return null;
      const cli = join(pnpmDir, entry, "node_modules", "tsx", "dist", "cli.mjs");
      return existsSync(cli) ? cli : null;
    } catch {
      return null;
    }
  }

  private resolvePackagedDaemonBundle(): {
    bundlePath: string;
    skillsDir?: string;
    binDir?: string;
  } | null {
    const candidates = [
      {
        bundlePath: join(process.resourcesPath, "daemon", "daemon.mjs"),
        skillsDir: join(process.resourcesPath, "skills"),
        binDir: join(process.resourcesPath, "bin"),
      },
      {
        bundlePath: join(this.repoRootDir, "apps", "desktop", "resources", "daemon", "daemon.mjs"),
        skillsDir: join(this.repoRootDir, "resources", "skills"),
        binDir: join(this.repoRootDir, "apps", "desktop", "resources", "bin"),
      },
    ];
    for (const c of candidates) {
      if (existsSync(c.bundlePath)) {
        return {
          bundlePath: c.bundlePath,
          skillsDir: existsSync(c.skillsDir) ? c.skillsDir : undefined,
          binDir: existsSync(c.binDir) ? c.binDir : undefined,
        };
      }
    }
    return null;
  }

  private resolveLocalNode22(): string {
    if (process.platform === "win32") {
      const voltaNode = "C:\\Program Files\\Volta\\node.exe";
      if (existsSync(voltaNode)) return voltaNode;
    }
    return "node";
  }

  /** 尝试停止端口上过期的旧版常驻 Daemon（升级安装包后避免继续复用旧版 daemon.mjs）。 */
  private async stopStaleDaemon(url: string, wslDistro?: string): Promise<void> {
    try {
      await fetch(`${url}/api/shutdown`, {
        method: "POST",
        signal: AbortSignal.timeout(1500),
      });
    } catch {
      // 旧版（如 v0.2.0 / v0.2.1）尚无 /api/shutdown，下面走 WSL 精准停端口兜底
    }

    for (let i = 0; i < 6; i += 1) {
      await new Promise((r) => setTimeout(r, 250));
      if (!(await probeDaemonHealth(url)).ok) return;
    }

    if (wslDistro && process.platform === "win32") {
      try {
        await execFileAsync(
          wslExeBinary(),
          [
            "-d",
            wslDistro,
            "--",
            "bash",
            "-lc",
            `PID=$(ss -tlnp 2>/dev/null | awk '/:${WSL_DAEMON_PORT} /{if (match($0,/pid=([0-9]+)/,m)) print m[1]}' | head -n1); [ -n "$PID" ] && kill "$PID" 2>/dev/null || true`,
          ],
          { timeout: 4000, windowsHide: true },
        );
        for (let i = 0; i < 8; i += 1) {
          await new Promise((r) => setTimeout(r, 250));
          if (!(await probeDaemonHealth(url)).ok) return;
        }
      } catch {
        // 忽略清理异常，回退复用或等待后续重试
      }
    }
  }

  /** 确保本机 Daemon 已在线，若尚未运行或版本过期则由 Electron 自动拉起并注入密钥。 */
  async ensureLocalDaemon(): Promise<boolean> {
    const packaged = this.resolvePackagedDaemonBundle();
    const expectedBuildId = packaged ? computeBundleBuildId(packaged.bundlePath) : null;
    const existing = await probeDaemonHealth(this.localDaemonUrl);
    if (existing.ok) {
      const stale = Boolean(
        expectedBuildId && existing.buildId !== expectedBuildId && (existing.activeRuns ?? 0) === 0,
      );
      if (!stale) {
        await this.onDaemonReady(this.localDaemonUrl);
        return true;
      }
      await this.stopStaleDaemon(this.localDaemonUrl);
    }

    const proxy = await resolveWindowsProxyUrl();
    const tsxCli = !app.isPackaged ? this.resolveLocalTsxCli() : null;
    const daemonEntry = join(this.repoRootDir, "apps", "daemon", "src", "main.ts");

    let command: string;
    let args: string[];
    let cwd: string;
    const extraEnv: NodeJS.ProcessEnv = {};

    if (packaged) {
      // 优先用 Electron 内置 Node 22+ (ELECTRON_RUN_AS_NODE=1) 启动单文件 Daemon（零外部 Node/node_modules 依赖，开发与生产一致）
      command = process.execPath;
      args = [packaged.bundlePath];
      cwd = dirname(packaged.bundlePath);
      extraEnv.ELECTRON_RUN_AS_NODE = "1";
      if (expectedBuildId) extraEnv.LUMI_DAEMON_BUILD_ID = expectedBuildId;
      if (packaged.skillsDir) extraEnv.LUMI_SKILLS_DIR = packaged.skillsDir;
      if (packaged.binDir) extraEnv.LUMI_BIN_DIR = packaged.binDir;
    } else if (tsxCli && existsSync(daemonEntry)) {
      command = this.resolveLocalNode22();
      args = [tsxCli, daemonEntry];
      cwd = join(this.repoRootDir, "apps", "daemon");
    } else {
      return false;
    }

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      LUMI_DAEMON_PORT: String(LOCAL_DAEMON_PORT),
      NO_PROXY: "localhost,127.0.0.1,::1",
      ...(proxy ? { HTTP_PROXY: proxy, HTTPS_PROXY: proxy } : {}),
      ...extraEnv,
    };

    const child = spawn(command, args, {
      cwd,
      stdio: "ignore",
      windowsHide: true,
      detached: !app.isPackaged,
      env,
    });
    if (app.isPackaged) {
      this.localChild = child;
      child.on("exit", () => {
        if (this.localChild === child) this.localChild = null;
        if (!this.shuttingDown && this.activeTarget === "local" && !this.localRestartTimer) {
          this.localRestartTimer = setTimeout(() => {
            this.localRestartTimer = null;
            if (!this.shuttingDown && this.activeTarget === "local") {
              void this.ensureLocalDaemon();
            }
          }, 1500);
          this.localRestartTimer.unref();
        }
      });
    } else {
      child.unref();
    }

    for (let i = 0; i < 20; i += 1) {
      await new Promise((r) => setTimeout(r, 500));
      if ((await probeDaemonHealth(this.localDaemonUrl)).ok) {
        await this.onDaemonReady(this.localDaemonUrl);
        return true;
      }
    }
    return false;
  }

  /**
   * 在 WSL 发行版内部原生拉起并常驻托管 Lumi Daemon（监听 127.0.0.1:18710）。
   * - 由 Electron 主进程直接持有 `wsl.exe` 子进程，避免 `nohup ... &` 退出后被 WSL 回收；
   * - 将打包 `daemon.mjs` 与 `skills/` 同步至 WSL 原生 ext4 目录并把日志落盘，杜绝 64KB stderr 管道死锁；
   * - 非预期退出时自动带指数退避重拉并重注凭据。
   */
  private async startWslNativeDaemon(distro: string): Promise<void> {
    if (this.wslChild && !this.wslChild.killed && this.wslChild.exitCode === null) {
      return;
    }
    if (this.wslStartingPromise) {
      return this.wslStartingPromise;
    }

    const startTask = (async () => {
      const packaged = this.resolvePackagedDaemonBundle();
      const expectedBuildId = packaged ? computeBundleBuildId(packaged.bundlePath) : null;
      const hostProxy = await resolveWindowsProxyUrl();
      if (this.shuttingDown) return;

      const script = buildWslDaemonScript({
        wslPort: WSL_DAEMON_PORT,
        bundlePathWsl: packaged ? windowsPathToWsl(packaged.bundlePath) : null,
        skillsDirWsl: packaged?.skillsDir ? windowsPathToWsl(packaged.skillsDir) : null,
        fallbackRepoWsl: windowsPathToWsl(this.repoRootDir),
        hostProxy: hostProxy ?? null,
        buildId: expectedBuildId,
      });

      const child = spawn(wslExeBinary(), ["-d", distro, "--", "bash", "-s"], {
        stdio: ["pipe", "ignore", "ignore"],
        windowsHide: true,
        env: { ...process.env, WSL_UTF8: "1", WSLENV: "" },
      });
      this.wslChild = child;
      child.stdin.write(script);
      child.stdin.end();
      child.on("exit", () => {
        if (this.wslChild === child) {
          this.wslChild = null;
          this.scheduleWslRestart();
        }
      });
      child.on("error", () => {
        if (this.wslChild === child) {
          this.wslChild = null;
          this.scheduleWslRestart();
        }
      });
    })().finally(() => {
      if (this.wslStartingPromise === startTask) this.wslStartingPromise = null;
    });

    this.wslStartingPromise = startTask;
    return startTask;
  }

  private async ensureWslDaemon(distro: string): Promise<boolean> {
    if (this.wslEnsurePromise) return this.wslEnsurePromise;

    const task = (async () => {
      const directUrl = `http://127.0.0.1:${WSL_DAEMON_PORT}`;
      const packaged = this.resolvePackagedDaemonBundle();
      const expectedBuildId = packaged ? computeBundleBuildId(packaged.bundlePath) : null;
      let readyUrl: string | null = null;

      const directProbe = await probeDaemonHealth(directUrl, "wsl");
      if (directProbe.ok) {
        const stale = Boolean(
          expectedBuildId &&
            directProbe.buildId !== expectedBuildId &&
            (directProbe.activeRuns ?? 0) === 0,
        );
        if (stale) {
          await this.stopStaleDaemon(directUrl, distro);
        } else {
          readyUrl = directUrl;
        }
      }

      if (!readyUrl && this.wslDaemonUrl) {
        const existingBridge = await probeDaemonHealth(this.wslDaemonUrl, "wsl");
        if (existingBridge.ok) {
          const stale = Boolean(
            expectedBuildId &&
              existingBridge.buildId !== expectedBuildId &&
              (existingBridge.activeRuns ?? 0) === 0,
          );
          if (stale) {
            await this.stopStaleDaemon(this.wslDaemonUrl, distro);
          } else {
            readyUrl = this.wslDaemonUrl;
          }
        }
      }

      if (!readyUrl) {
        await this.startWslNativeDaemon(distro);
        // WSL 冷启动可能需要 10~20 秒，留足等待窗口避免误判超时回退到 Windows
        for (let i = 0; i < 50; i += 1) {
          if (this.shuttingDown) return false;
          await new Promise((r) => setTimeout(r, 500));
          if ((await probeDaemonHealth(directUrl, "wsl")).ok) {
            readyUrl = directUrl;
            break;
          }
        }
        if (!readyUrl && !this.shuttingDown) {
          const bridgedUrl = await this.startWslTcpStdioBridge(distro);
          if ((await probeDaemonHealth(bridgedUrl, "wsl")).ok) {
            readyUrl = bridgedUrl;
          }
        }
      }

      if (!readyUrl) {
        return false;
      }

      this.wslDaemonUrl = readyUrl;
      this.wslRestartAttempts = 0;
      await this.onDaemonReady(readyUrl);
      this.startWslWatchdog();
      return true;
    })().finally(() => {
      if (this.wslEnsurePromise === task) this.wslEnsurePromise = null;
    });

    this.wslEnsurePromise = task;
    return task;
  }

  /**
   * Orca 同款 `wsl-orcad-stdio-bridge` 回退通道：
   * 若 Windows 上 `127.0.0.1:18710` localhost 转发不可达，在 Windows 侧起本地 TCP 监听，
   * 每条连接经 `wsl.exe -d <distro> -- node` 管道直连 WSL 内的 `127.0.0.1:18710`。
   */
  private async startWslTcpStdioBridge(distro: string): Promise<string> {
    if (this.wslBridgeServer) {
      const addr = this.wslBridgeServer.address();
      if (addr && typeof addr !== "string") {
        return `http://127.0.0.1:${addr.port}`;
      }
    }

    const pipeScript = `const net=require("net");const s=net.connect(${WSL_DAEMON_PORT},"127.0.0.1");process.stdin.pipe(s);s.pipe(process.stdout);s.on("error",()=>process.exit(1));s.on("close",()=>process.exit(0));`;

    const server = createServer((socket) => {
      const child = spawn(
        wslExeBinary(),
        [
          "-d",
          distro,
          "--",
          "bash",
          "-lc",
          `NODE_BIN=$(ls "$HOME"/.nvm/versions/node/v22*/bin/node 2>/dev/null | head -n1); exec "\${NODE_BIN:-node}" -e '${pipeScript}'`,
        ],
        {
          stdio: ["pipe", "pipe", "ignore"],
          windowsHide: true,
          env: { ...process.env, WSL_UTF8: "1", WSLENV: "" },
        },
      );
      socket.pipe(child.stdin);
      child.stdout.pipe(socket);
      const cleanup = () => {
        socket.destroy();
        child.kill();
      };
      socket.on("close", () => child.kill());
      socket.on("error", cleanup);
      child.on("close", () => socket.end());
      child.on("error", cleanup);
    });

    await new Promise<void>((resolvePromise, rejectPromise) => {
      server.once("error", rejectPromise);
      server.listen(0, "127.0.0.1", () => resolvePromise());
    });
    this.wslBridgeServer = server;
    const addr = server.address();
    if (!addr || typeof addr === "string") {
      throw new Error("WSL 桥接端口分配失败");
    }
    return `http://127.0.0.1:${addr.port}`;
  }

  /** 切换运行宿主（Windows 本机 Daemon <-> WSL 原生 Daemon），自动拉起并同步凭据。 */
  async switchHost(target: HostTarget, preferredDistro?: string | null): Promise<HostStatus> {
    if (target === "local" || process.platform !== "win32") {
      this.activeTarget = "local";
      this.stopWslWatchdog();
      if (this.wslRestartTimer) {
        clearTimeout(this.wslRestartTimer);
        this.wslRestartTimer = null;
      }
      await this.ensureLocalDaemon();
      return this.getStatus();
    }

    const distros = await this.listWslDistros();
    const distro =
      preferredDistro && distros.includes(preferredDistro) ? preferredDistro : distros[0];
    if (!distro) {
      throw new Error("未检测到可用的 WSL 发行版");
    }

    const ok = await this.ensureWslDaemon(distro);
    if (!ok) {
      throw new Error(`无法连接到 WSL (${distro}) 内的 Lumi 后台服务`);
    }

    this.activeTarget = "wsl";
    this.activeDistro = distro;
    return this.getStatus();
  }

  shutdown(): void {
    this.shuttingDown = true;
    this.stopWslWatchdog();
    if (this.wslRestartTimer) {
      clearTimeout(this.wslRestartTimer);
      this.wslRestartTimer = null;
    }
    if (this.localRestartTimer) {
      clearTimeout(this.localRestartTimer);
      this.localRestartTimer = null;
    }
    try {
      this.wslBridgeServer?.close();
    } catch {
      // 忽略
    }
    if (this.localChild && !this.localChild.killed) {
      this.localChild.kill();
      this.localChild = null;
    }
    if (this.wslChild && !this.wslChild.killed) {
      this.wslChild.kill();
      this.wslChild = null;
    }
  }
}

export function resolveRepoRootFromMain(mainDir: string): string {
  // apps/desktop/out/main -> repo root
  return resolve(mainDir, "..", "..", "..", "..");
}
