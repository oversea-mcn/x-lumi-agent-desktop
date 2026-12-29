import { type ChildProcess, execFile, spawn } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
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
): Promise<{ ok: boolean; hostKind?: string }> {
  try {
    const res = await fetch(`${url}/healthz`, { signal: AbortSignal.timeout(1500) });
    if (!res.ok) return { ok: false };
    const json = (await res.json()) as { ok?: boolean; hostKind?: string };
    if (!json.ok) return { ok: false };
    if (expectedHostKind && json.hostKind && json.hostKind !== expectedHostKind) {
      return { ok: false, hostKind: json.hostKind };
    }
    return { ok: true, hostKind: json.hostKind };
  } catch {
    return { ok: false };
  }
}

/**
 * Orca 同款双宿主 Daemon 管理器：
 * 1. 本机 Daemon（Windows / macOS / Linux，默认 18700）：Electron 启动时自动检测并托管。
 * 2. WSL 原生 Daemon（运行在 WSL 发行版内部，监听 18710）：
 *    彻底避开从 Windows 跨界拼 `wsl.exe` 命令行参数；优先直连 WSL2 localhost 转发，
 *    若宿主机禁用了 localhost 转发则自动回退到 Orca 同款 `wsl.exe` TCP stdio 桥。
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

  /** 确保本机 Daemon 已在线，若尚未运行则由 Electron 自动拉起并注入密钥。 */
  async ensureLocalDaemon(): Promise<boolean> {
    if ((await probeDaemonHealth(this.localDaemonUrl)).ok) {
      await this.onDaemonReady(this.localDaemonUrl);
      return true;
    }

    const proxy = await resolveWindowsProxyUrl();
    const packaged = this.resolvePackagedDaemonBundle();
    const tsxCli = !app.isPackaged ? this.resolveLocalTsxCli() : null;
    const daemonEntry = join(this.repoRootDir, "apps", "daemon", "src", "main.ts");

    let command: string;
    let args: string[];
    let cwd: string;
    const extraEnv: NodeJS.ProcessEnv = {};

    if (app.isPackaged && packaged) {
      // 生产安装包：直接用 Electron 内置 Node 22+ (ELECTRON_RUN_AS_NODE=1) 启动单文件 Daemon，零外部 Node 依赖
      command = process.execPath;
      args = [packaged.bundlePath];
      cwd = dirname(packaged.bundlePath);
      extraEnv.ELECTRON_RUN_AS_NODE = "1";
      if (packaged.skillsDir) extraEnv.LUMI_SKILLS_DIR = packaged.skillsDir;
      if (packaged.binDir) extraEnv.LUMI_BIN_DIR = packaged.binDir;
    } else if (tsxCli && existsSync(daemonEntry)) {
      command = this.resolveLocalNode22();
      args = [tsxCli, daemonEntry];
      cwd = join(this.repoRootDir, "apps", "daemon");
    } else if (packaged) {
      command = process.execPath;
      args = [packaged.bundlePath];
      cwd = dirname(packaged.bundlePath);
      extraEnv.ELECTRON_RUN_AS_NODE = "1";
      if (packaged.skillsDir) extraEnv.LUMI_SKILLS_DIR = packaged.skillsDir;
      if (packaged.binDir) extraEnv.LUMI_BIN_DIR = packaged.binDir;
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
   * 由 Electron 主进程直接持有 `wsl.exe` 子进程（参考 Orca `wsl-distro-holder`），
   * 避免 `nohup ... &` 退出后被 WSL 回收，并用 Base64 单行传脚本杜绝命令行转义问题。
   */
  private startWslNativeDaemon(distro: string): void {
    if (this.wslChild && !this.wslChild.killed && this.wslChild.exitCode === null) {
      return;
    }

    const packaged = this.resolvePackagedDaemonBundle();
    const b64Bundle = packaged
      ? Buffer.from(windowsPathToWsl(packaged.bundlePath), "utf8").toString("base64")
      : "";
    const b64Skills = packaged?.skillsDir
      ? Buffer.from(windowsPathToWsl(packaged.skillsDir), "utf8").toString("base64")
      : "";
    const winRepoAsWsl = windowsPathToWsl(this.repoRootDir);
    const b64FallbackRepo = Buffer.from(winRepoAsWsl, "utf8").toString("base64");

    const scriptLines = [
      "set -e",
      'export PATH="$HOME/.local/bin:$HOME/.volta/bin:$HOME/.local/share/pnpm:/usr/local/bin:$PATH"',
      'NODE_BIN=""',
      'for cand in "$HOME"/.nvm/versions/node/v22*/bin/node "$HOME"/.nvm/versions/node/v23*/bin/node "$HOME"/.nvm/versions/node/v24*/bin/node "$HOME/.volta/bin/node" "$(command -v node 2>/dev/null || true)"; do',
      '  if [ -n "$cand" ] && [ -x "$cand" ]; then NODE_BIN="$cand"; break; fi',
      "done",
      'if [ -z "$NODE_BIN" ]; then echo "missing node 22+" >&2; exit 1; fi',
      'mkdir -p "$HOME/.local/share/lumi-desktop"',
      `export LUMI_DAEMON_PORT="${WSL_DAEMON_PORT}"`,
      'export LUMI_DAEMON_HOST="127.0.0.1"',
      ...(b64Skills ? [`export LUMI_SKILLS_DIR=$(printf '%s' '${b64Skills}' | base64 -d)`] : []),
      ...(b64Bundle
        ? [
            `BUNDLE_PATH=$(printf '%s' '${b64Bundle}' | base64 -d)`,
            'if [ -f "$BUNDLE_PATH" ]; then exec "$NODE_BIN" "$BUNDLE_PATH"; fi',
          ]
        : []),
      `FALLBACK_REPO=$(printf '%s' '${b64FallbackRepo}' | base64 -d)`,
      'REPO_DIR=""',
      'if [ -d "$HOME/x-lumi-agent-desktop/apps/daemon" ] && [ -d "$HOME/x-lumi-agent-desktop/node_modules/.pnpm" ]; then REPO_DIR="$HOME/x-lumi-agent-desktop"; elif [ -d "$FALLBACK_REPO/apps/daemon" ]; then REPO_DIR="$FALLBACK_REPO"; fi',
      'if [ -z "$REPO_DIR" ]; then echo "missing daemon repo" >&2; exit 1; fi',
      'TSX_CLI=$(ls "$REPO_DIR"/node_modules/.pnpm/tsx@*/node_modules/tsx/dist/cli.mjs 2>/dev/null | head -n1)',
      'if [ -z "$TSX_CLI" ]; then echo "missing tsx" >&2; exit 1; fi',
      'cd "$REPO_DIR/apps/daemon"',
      'exec "$NODE_BIN" "$TSX_CLI" "$REPO_DIR/apps/daemon/src/main.ts"',
    ];

    void resolveWindowsProxyUrl().then((hostProxy) => {
      const fullLines = [...scriptLines];
      if (hostProxy) {
        const b64Proxy = Buffer.from(hostProxy, "utf8").toString("base64");
        fullLines.splice(
          fullLines.length - 4,
          0,
          `HOST_PROXY=$(printf '%s' '${b64Proxy}' | base64 -d)`,
          "LUMI_GW=$(ip route show default 2>/dev/null | awk '{print $3; exit}')",
          'if [ -n "$LUMI_GW" ]; then HOST_PROXY=$(printf "%s" "$HOST_PROXY" | sed -E "s#(https?://)(127\\.0\\.0\\.1|localhost)#\\1$LUMI_GW#"); fi',
          'export HTTP_PROXY="$HOST_PROXY" HTTPS_PROXY="$HOST_PROXY" http_proxy="$HOST_PROXY" https_proxy="$HOST_PROXY" NO_PROXY="localhost,127.0.0.1,::1" no_proxy="localhost,127.0.0.1,::1"',
        );
      }
      const child = spawn(wslExeBinary(), ["-d", distro, "--", "bash", "-s"], {
        stdio: ["pipe", "ignore", "pipe"],
        windowsHide: true,
        env: { ...process.env, WSL_UTF8: "1", WSLENV: "" },
      });
      this.wslChild = child;
      child.stdin.write(`${fullLines.join("\n")}\n`);
      child.stdin.end();
      child.on("exit", () => {
        if (this.wslChild === child) this.wslChild = null;
      });
    });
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
      await this.ensureLocalDaemon();
      return this.getStatus();
    }

    const distros = await this.listWslDistros();
    const distro =
      preferredDistro && distros.includes(preferredDistro) ? preferredDistro : distros[0];
    if (!distro) {
      throw new Error("未检测到可用的 WSL 发行版");
    }

    const directUrl = `http://127.0.0.1:${WSL_DAEMON_PORT}`;
    let readyUrl: string | null = null;

    if ((await probeDaemonHealth(directUrl, "wsl")).ok) {
      readyUrl = directUrl;
    } else {
      this.startWslNativeDaemon(distro);
      for (let i = 0; i < 20; i += 1) {
        await new Promise((r) => setTimeout(r, 500));
        if ((await probeDaemonHealth(directUrl, "wsl")).ok) {
          readyUrl = directUrl;
          break;
        }
      }
      if (!readyUrl) {
        const bridgedUrl = await this.startWslTcpStdioBridge(distro);
        if ((await probeDaemonHealth(bridgedUrl, "wsl")).ok) {
          readyUrl = bridgedUrl;
        }
      }
    }

    if (!readyUrl) {
      throw new Error(`无法连接到 WSL (${distro}) 内的 Lumi 后台服务`);
    }

    this.activeTarget = "wsl";
    this.activeDistro = distro;
    this.wslDaemonUrl = readyUrl;
    await this.onDaemonReady(readyUrl);
    return this.getStatus();
  }

  shutdown(): void {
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
