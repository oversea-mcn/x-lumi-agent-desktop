import { execFile, spawn } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import type { DetectedCliEngine, WslEnvironmentInfo } from "@lumi-desktop/engine-core";

const execFileAsync = promisify(execFile);

interface CliCandidate {
  kind: DetectedCliEngine["kind"];
  label: string;
  binaries: readonly string[];
  acpAdapterBinaries?: readonly string[];
  acpMode: "native" | "adapter";
  adapterPackage?: string;
  extraWinDirs?: (home: string, localAppData?: string) => string[];
  extraPosixDirs?: (home: string) => string[];
}

const CLI_CANDIDATES: readonly CliCandidate[] = [
  {
    kind: "acp-claude",
    label: "Claude Code",
    binaries: ["claude"],
    acpAdapterBinaries: ["claude-agent-acp"],
    acpMode: "adapter",
    adapterPackage: "@agentclientprotocol/claude-agent-acp",
    extraWinDirs: (home) => [join(home, ".claude", "local")],
    extraPosixDirs: (home) => [
      join(home, ".claude", "local", "bin"),
      join(home, ".claude", "local"),
    ],
  },
  {
    kind: "acp-codex",
    label: "Codex",
    binaries: ["codex"],
    acpAdapterBinaries: ["codex-acp"],
    acpMode: "adapter",
    adapterPackage: "@agentclientprotocol/codex-acp",
    extraWinDirs: (home, localAppData) => [
      join(localAppData ?? join(home, "AppData", "Local"), "Programs", "OpenAI", "Codex", "bin"),
      join(home, ".codex", "bin"),
    ],
    extraPosixDirs: (home) => [join(home, ".codex", "bin")],
  },
  {
    kind: "acp-antigravity",
    label: "Antigravity（反重力）",
    binaries: ["agy", "antigravity"],
    acpMode: "native",
    extraWinDirs: (home, localAppData) => [
      join(localAppData ?? join(home, "AppData", "Local"), "agy", "bin"),
      join(home, ".gemini", "bin"),
    ],
    extraPosixDirs: (home) => [join(home, ".gemini", "bin")],
  },
  {
    kind: "acp-gemini",
    label: "Gemini CLI",
    binaries: ["gemini"],
    acpMode: "native",
  },
];

/** 收集 macOS/Linux 上常见的用户工具与 Node 版本管理器 bin 目录（解决 Finder GUI 启动缺少 ~/.zshrc PATH 问题）。 */
export function collectPosixToolDirs(home = homedir()): string[] {
  const dirs: string[] = [
    join(home, ".local", "bin"),
    join(home, ".claude", "local", "bin"),
    join(home, ".codex", "bin"),
    join(home, ".gemini", "bin"),
    join(home, ".volta", "bin"),
    join(home, ".bun", "bin"),
    join(home, ".npm-global", "bin"),
    join(home, ".local", "share", "pnpm"),
    join(home, "Library", "pnpm"),
    join(home, ".fnm", "current", "bin"),
    join(home, ".asdf", "shims"),
    join(home, ".local", "share", "mise", "shims"),
  ];

  // 扫描 nvm 安装的 Node 版本目录（优先最新版本，且排在 /usr/local/bin 之前避免命中古旧系统残留）
  const nvmDir = join(home, ".nvm", "versions", "node");
  if (existsSync(nvmDir)) {
    try {
      const versions = readdirSync(nvmDir).sort((a, b) =>
        b.localeCompare(a, undefined, { numeric: true }),
      );
      for (const ver of versions) {
        dirs.push(join(nvmDir, ver, "bin"));
      }
    } catch {
      // 忽略目录读取权限错误
    }
  }

  dirs.push("/opt/homebrew/bin", "/opt/homebrew/sbin", "/usr/local/bin");

  return dirs.filter((d) => existsSync(d));
}

/** 构造包含常用开发工具与二进制所在目录的去重 PATH，避免 macOS GUI 启动找不到 node。 */
export function buildEnrichedCliPath(
  existingPath: string | undefined,
  binaryPath?: string,
  platform: NodeJS.Platform = process.platform,
): string {
  const sep = platform === "win32" ? ";" : delimiter;
  const parts: string[] = [];
  const seen = new Set<string>();

  const pushDir = (dir: string | undefined) => {
    const trimmed = dir?.trim();
    if (!trimmed) return;
    const key = platform === "win32" ? trimmed.toLowerCase() : trimmed;
    if (seen.has(key)) return;
    seen.add(key);
    parts.push(trimmed);
  };

  if (binaryPath) {
    pushDir(dirname(binaryPath));
  }
  for (const item of (existingPath ?? "").split(sep)) {
    pushDir(item);
  }
  if (platform !== "win32") {
    for (const dir of collectPosixToolDirs()) {
      pushDir(dir);
    }
    pushDir("/usr/bin");
    pushDir("/bin");
  }
  return parts.join(sep);
}

/**
 * 构造干净的外部 CLI / SDK 子进程环境变量（参考 Orca `buildClaudeChildProcessEnv` / `scrubAgyHostEnvironment`）：
 * - 清理平台敏感密钥与嵌套会话环境变量（避免 `CLAUDECODE` 阻止子进程启动）；
 * - 补全 macOS/Linux 登录 Shell 与 Homebrew/nvm/Volta PATH；
 * - 禁止 `agy` 后台自动更新抢焦点/中途替换二进制。
 */
export function buildCleanCliEnv(binaryPath?: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of Object.keys(env)) {
    if (
      /^(LUMI_.*(KEY|TOKEN|SECRET|COOKIE)|OPENROUTER_API_KEY|LUMIPATH_API_TOKEN|CLAUDECODE|CLAUDE_CODE_ENTRYPOINT)$/i.test(
        key,
      )
    ) {
      delete env[key];
    }
  }
  env.PATH = buildEnrichedCliPath(env.PATH, binaryPath);
  env.AGY_CLI_DISABLE_AUTO_UPDATE = "true";
  return env;
}

/** 将 Windows 路径（盘符或 \\wsl.localhost\...）转为 WSL Linux 路径。 */
export function windowsPathToWsl(winPath: string): string {
  const trimmed = winPath.trim();
  if (!trimmed) return "/";
  if (trimmed.startsWith("/")) return trimmed;

  const uncMatch = /^\\\\wsl(?:\.localhost|\$)\\[^\\]+(\\.*)?$/i.exec(trimmed);
  if (uncMatch) {
    const rest = (uncMatch[1] ?? "/").replace(/\\/g, "/");
    return rest.startsWith("/") ? rest : `/${rest}`;
  }

  const driveMatch = /^([a-zA-Z]):[\\/](.*)$/.exec(trimmed);
  if (driveMatch?.[1]) {
    const drive = driveMatch[1].toLowerCase();
    const rest = (driveMatch[2] ?? "").replace(/\\/g, "/");
    return `/mnt/${drive}/${rest}`.replace(/\/+$/, "") || `/mnt/${drive}`;
  }

  return trimmed.replace(/\\/g, "/");
}

/** 解码 wsl.exe 输出（参考 Orca `decodeWslExeOutput`：兼容 UTF-16LE 与 UTF-8）。 */
export function decodeWslExeOutput(bytes: Buffer): string {
  return bytes.includes(0) ? bytes.toString("utf16le") : bytes.toString("utf8");
}

/** 探测 Windows 主机上的 WSL 发行版列表（自动排除 docker-desktop）。 */
export async function detectWslEnvironment(): Promise<WslEnvironmentInfo> {
  if (process.platform !== "win32") {
    return { available: false, distros: [], defaultDistro: null };
  }

  return new Promise((resolve) => {
    const systemRoot = process.env.SystemRoot ?? "C:\\Windows";
    const wslExe = join(systemRoot, "System32", "wsl.exe");
    const proc = spawn(existsSync(wslExe) ? wslExe : "wsl.exe", ["-l", "-q"], {
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
      env: { ...process.env, WSL_UTF8: "1" },
    });

    const chunks: Buffer[] = [];
    const timer = setTimeout(() => {
      proc.kill();
      resolve({ available: false, distros: [], defaultDistro: null });
    }, 3000);

    proc.stdout.on("data", (c: Buffer) => chunks.push(c));
    proc.on("error", () => {
      clearTimeout(timer);
      resolve({ available: false, distros: [], defaultDistro: null });
    });
    proc.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        resolve({ available: false, distros: [], defaultDistro: null });
        return;
      }
      const text = decodeWslExeOutput(Buffer.concat(chunks));
      const distros = text
        .replace(/\uFEFF/g, "")
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter((s) => s.length > 0 && !/^docker-desktop/i.test(s));
      resolve({
        available: distros.length > 0,
        distros,
        defaultDistro: distros[0] ?? null,
      });
    });
  });
}

function getLocalFallbackDirs(candidate: CliCandidate): string[] {
  const home = homedir();
  if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA?.trim();
    return [
      ...(candidate.extraWinDirs?.(home, localAppData) ?? []),
      join(home, ".local", "bin"),
      join(home, "AppData", "Roaming", "npm"),
    ];
  }
  return [...(candidate.extraPosixDirs?.(home) ?? []), ...collectPosixToolDirs(home)];
}

async function resolveLocalBinary(binary: string, extraDirs: string[]): Promise<string | null> {
  const isWin = process.platform === "win32";
  const sep = isWin ? ";" : delimiter;
  const exts = isWin ? [".exe", ".cmd", ".bat", ""] : [""];

  // 1. 优先尊重用户当前 PATH 顺序（与终端 `which` / `where` 一致），再查常见工具目录兜底
  const searchDirs: string[] = [];
  const seen = new Set<string>();
  const addDir = (d: string) => {
    const trimmed = d.trim();
    if (!trimmed) return;
    const key = isWin ? trimmed.toLowerCase() : trimmed;
    if (seen.has(key)) return;
    seen.add(key);
    searchDirs.push(trimmed);
  };
  for (const dir of (process.env.PATH ?? "").split(sep)) addDir(dir);
  for (const dir of extraDirs) addDir(dir);

  const probeMacCodex = process.platform === "darwin" && binary === "codex";
  if (probeMacCodex) {
    for (const root of [join(homedir(), "Applications"), "/Applications"]) {
      addDir(join(root, "Codex.app", "Contents", "Resources"));
      addDir(
        join(
          root,
          "ChatGPT.app",
          "Contents",
          "Resources",
          "codex-cli",
          "CodexCLI.app",
          "Contents",
          "MacOS",
        ),
      );
    }
  }

  for (const dir of searchDirs) {
    for (const ext of exts) {
      const candidate = join(dir, `${binary}${ext}`);
      if (!existsSync(candidate)) continue;
      if (!probeMacCodex) return candidate;
      if (!isAbsolute(candidate)) continue;
      try {
        // A launcher can exist even if its platform executable is missing.
        const { stdout } = await execFileAsync(candidate, ["--version"], {
          env: buildCleanCliEnv(candidate),
          timeout: 3000,
        });
        if (/^codex(?:-cli)?\s+\d+\./m.test(stdout)) return candidate;
      } catch {
        // Keep looking for a working installation.
      }
    }
  }

  if (probeMacCodex) return null;

  // 2. 回退到系统 where / which（注入补全后的 PATH）
  try {
    const { stdout } = await execFileAsync(isWin ? "where" : "which", [binary], {
      timeout: 3000,
      windowsHide: true,
      env: {
        ...process.env,
        PATH: buildEnrichedCliPath(process.env.PATH),
      },
    });
    const lines = stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) return null;
    if (isWin) {
      const preferred = lines.find((l) => /\.(exe|cmd|bat)$/i.test(l));
      return preferred ?? lines[0] ?? null;
    }
    return lines[0] ?? null;
  } catch {
    return null;
  }
}

const CLI_DETECT_TTL_MS = 60_000;
let cachedCliDetection: { at: number; data: DetectedCliEngine[] } | null = null;
let cliDetectionInFlight: Promise<DetectedCliEngine[]> | null = null;

/** 探测当前宿主机（Windows / macOS / WSL Linux 原生 Daemon）已安装的外部运行时（带 60s 内存缓存与并发去重）。 */
export async function detectInstalledCliEngines(opts?: {
  refresh?: boolean;
}): Promise<DetectedCliEngine[]> {
  const now = Date.now();
  if (!opts?.refresh && cachedCliDetection && now - cachedCliDetection.at < CLI_DETECT_TTL_MS) {
    return cachedCliDetection.data;
  }
  if (cliDetectionInFlight) return cliDetectionInFlight;

  cliDetectionInFlight = Promise.all(
    CLI_CANDIDATES.map(async (c) => {
      const extraDirs = getLocalFallbackDirs(c);
      let resolvedPath: string | null = null;
      let matchedBinary = c.binaries[0] ?? c.kind;
      for (const bin of c.binaries) {
        const found = await resolveLocalBinary(bin, extraDirs);
        if (found) {
          resolvedPath = found;
          matchedBinary = bin;
          break;
        }
      }

      // 若安装了官方 ACP 适配器（如 claude-agent-acp / codex-acp），优先标记 native ACP
      let resolvedAcpMode: "native" | "adapter" = c.acpMode;
      if (c.acpAdapterBinaries) {
        for (const adapterBin of c.acpAdapterBinaries) {
          const adapterFound = await resolveLocalBinary(adapterBin, extraDirs);
          if (adapterFound) {
            resolvedPath = adapterFound;
            matchedBinary = adapterBin;
            resolvedAcpMode = "native";
            break;
          }
        }
      }

      const localAvailable = resolvedPath !== null;

      return {
        kind: c.kind,
        label: c.label,
        binary: matchedBinary,
        resolvedPath,
        available: localAvailable,
        localAvailable,
        wslAvailable: process.platform === "linux" ? localAvailable : false,
        wslDistro: process.env.WSL_DISTRO_NAME ?? null,
        wslPath: process.platform === "linux" ? resolvedPath : null,
        acpMode: resolvedAcpMode,
        adapterPackage: c.adapterPackage,
      };
    }),
  )
    .then((data) => {
      cachedCliDetection = { at: Date.now(), data };
      return data;
    })
    .finally(() => {
      cliDetectionInFlight = null;
    });

  return cliDetectionInFlight;
}
