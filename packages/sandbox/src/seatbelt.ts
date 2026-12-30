import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, normalize, win32 as pathWin32, relative, resolve } from "node:path";

export interface SandboxPolicyOptions {
  workspaceDir: string;
  extraReadDirs?: readonly string[];
  extraWriteDirs?: readonly string[];
  allowNetwork?: boolean;
  homeDir?: string;
}

/** macOS/Linux 默认禁止 Agent 访问的敏感宿主目录（相对 $HOME）。 */
export const DENIED_HOME_SUBPATHS = [
  ".ssh",
  ".aws",
  ".gnupg",
  ".kube",
  ".netrc",
  ".npmrc",
  "Library/Keychains",
  "Library/Application Support/Google/Chrome",
  "Library/Application Support/Arc",
] as const;

/** Windows 下命令前检拦截的高危凭据与宿主敏感路径模式。 */
export const WINDOWS_BLOCKED_COMMAND_PATTERNS: readonly RegExp[] = [
  /\bcmdkey\b/i,
  /\bvaultcmd\b/i,
  /\breg\s+(query|export|save)\b.*(sam|security|credentials)/i,
  /[\\/]\.ssh([\\/]|$)/i,
  /[\\/]\.aws([\\/]|$)/i,
  /[\\/]\.gnupg([\\/]|$)/i,
  /AppData[\\/]Local[\\/]Google[\\/]Chrome[\\/]User Data/i,
  /AppData[\\/]Local[\\/]Microsoft[\\/]Edge[\\/]User Data/i,
  /AppData[\\/]Roaming[\\/]Microsoft[\\/]Credentials/i,
];

function escapeSbplString(input: string): string {
  return input.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

/**
 * 生成 macOS Seatbelt (`sandbox-exec -p`) 策略文本。
 */
export function buildSeatbeltProfile(options: SandboxPolicyOptions): string {
  const home = resolve(options.homeDir ?? homedir());
  const wsDir = resolve(options.workspaceDir);
  const extraRead = (options.extraReadDirs ?? []).map((p) => resolve(p));
  const extraWrite = (options.extraWriteDirs ?? []).map((p) => resolve(p));

  const lines: string[] = [
    "(version 1)",
    "(allow default)",
    ";; 限制文件写入：仅放行当前工作区、显式授权目录与临时目录",
    "(deny file-write*)",
    `(allow file-write* (subpath "${escapeSbplString(wsDir)}"))`,
    '(allow file-write* (subpath "/tmp"))',
    '(allow file-write* (subpath "/private/tmp"))',
    '(allow file-write* (subpath "/var/folders"))',
    '(allow file-write* (subpath "/private/var/folders"))',
    '(allow file-write* (subpath "/dev"))',
  ];

  for (const dir of extraWrite) {
    lines.push(`(allow file-write* (subpath "${escapeSbplString(dir)}"))`);
  }

  lines.push(";; 显式拒绝敏感宿主凭据目录（包括读和写）");
  for (const sub of DENIED_HOME_SUBPATHS) {
    const full = resolve(home, sub);
    lines.push(`(deny file-read* file-write* (subpath "${escapeSbplString(full)}"))`);
  }

  for (const dir of extraRead) {
    lines.push(`(allow file-read* (subpath "${escapeSbplString(dir)}"))`);
  }

  if (!options.allowNetwork) {
    lines.push(
      ";; 默认只允许访问本机回环（本地 Daemon / Ollama），禁止子进程直接外连公网",
      "(deny network-outbound)",
      '(allow network-outbound (remote ip "localhost:*"))',
      '(allow network-outbound (remote ip "127.0.0.1:*"))',
      "(allow network-outbound (remote unix-socket))",
    );
  }

  return `${lines.join("\n")}\n`;
}

/** Windows 命令安全前检：阻断明显探测宿主凭据管理器或敏感目录的命令。 */
export function assertWindowsCommandAllowed(command: string): void {
  for (const pattern of WINDOWS_BLOCKED_COMMAND_PATTERNS) {
    if (pattern.test(command)) {
      throw new Error(`命令命中 Windows 安全策略限制，已阻止执行: ${pattern.source}`);
    }
  }
}

/**
 * 校验目标路径是否在允许的根目录白名单内（防路径穿越）。
 * 支持 POSIX 与 Windows（盘符与大小写不敏感比较）。
 */
export function assertPathWithinRoots(
  targetPath: string,
  allowedRoots: readonly string[],
  platform: NodeJS.Platform = process.platform,
): string {
  if (platform === "win32") {
    const normalizedTarget = pathWin32.resolve(pathWin32.normalize(targetPath));
    const lowerTarget = normalizedTarget.toLowerCase();
    for (const root of allowedRoots) {
      const normalizedRoot = pathWin32.resolve(pathWin32.normalize(root));
      const rel = pathWin32.relative(normalizedRoot.toLowerCase(), lowerTarget);
      if (rel === "" || (!rel.startsWith("..") && !pathWin32.isAbsolute(rel))) {
        return normalizedTarget;
      }
    }
    throw new Error(`路径超出当前工作区授权范围: ${targetPath}`);
  }

  const normalizedTarget = resolve(normalize(targetPath));
  for (const root of allowedRoots) {
    const normalizedRoot = resolve(normalize(root));
    const rel = relative(normalizedRoot, normalizedTarget);
    if (rel === "" || (!rel.startsWith("..") && !isAbsolute(rel))) {
      return normalizedTarget;
    }
  }
  throw new Error(`路径超出当前工作区授权范围: ${targetPath}`);
}

/** 构造剥离一切密钥环境变量的子进程环境（Windows / macOS / Linux 通用）。 */
export function buildCleanChildEnv(
  workspaceDir: string,
  platform: NodeJS.Platform = process.platform,
  hostEnv: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  if (platform === "win32") {
    const tmpDir = pathWin32.join(workspaceDir, ".lumi-tmp");
    const env: Record<string, string> = {
      PATH: hostEnv.PATH ?? hostEnv.Path ?? "C:\\Windows\\System32;C:\\Windows",
      SystemRoot: hostEnv.SystemRoot ?? "C:\\Windows",
      WINDIR: hostEnv.WINDIR ?? "C:\\Windows",
      COMSPEC: hostEnv.COMSPEC ?? "C:\\Windows\\System32\\cmd.exe",
      PATHEXT: hostEnv.PATHEXT ?? ".COM;.EXE;.BAT;.CMD;.PS1",
      USERPROFILE: workspaceDir,
      HOME: workspaceDir,
      APPDATA: tmpDir,
      LOCALAPPDATA: tmpDir,
      TEMP: tmpDir,
      TMP: tmpDir,
      LUMI_WORKSPACE_DIR: workspaceDir,
    };
    return env;
  }

  return {
    PATH: hostEnv.PATH ?? "/usr/local/bin:/usr/bin:/bin:/opt/homebrew/bin",
    HOME: workspaceDir,
    TMPDIR: hostEnv.TMPDIR ?? "/tmp",
    LANG: hostEnv.LANG ?? "en_US.UTF-8",
    TERM: "dumb",
    LUMI_WORKSPACE_DIR: workspaceDir,
  };
}

export interface RunSandboxedCommandOptions {
  command: string;
  workspaceDir: string;
  extraReadDirs?: readonly string[];
  extraWriteDirs?: readonly string[];
  allowNetwork?: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export type SandboxMode = "macos-seatbelt" | "windows-restricted-shell" | "posix-restricted-env";

export interface SandboxedCommandResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  sandboxMode: SandboxMode;
  sandboxedWithSeatbelt: boolean;
  timedOut: boolean;
}

const MAX_OUTPUT_BYTES = 256 * 1024;

/**
 * 跨平台受控 Shell 命令执行器：
 * - macOS：`/usr/bin/sandbox-exec` Seatbelt 策略 + `/bin/bash -lc` + 零密钥环境；
 * - Windows：命令凭据前检 + `powershell.exe -NoProfile -NonInteractive` + 重定向 `USERPROFILE/APPDATA` 与零密钥环境；
 * - Linux：工作区 cwd + 零密钥环境。
 */
export function runSandboxedShell(
  options: RunSandboxedCommandOptions,
): Promise<SandboxedCommandResult> {
  const wsDir = resolve(options.workspaceDir);
  const timeoutMs = options.timeoutMs ?? 120_000;
  const platform = process.platform;

  let cmd: string;
  let args: string[];
  let sandboxMode: SandboxMode;

  if (platform === "darwin") {
    sandboxMode = "macos-seatbelt";
    cmd = "/usr/bin/sandbox-exec";
    args = [
      "-p",
      buildSeatbeltProfile({
        workspaceDir: wsDir,
        extraReadDirs: options.extraReadDirs,
        extraWriteDirs: options.extraWriteDirs,
        allowNetwork: options.allowNetwork,
      }),
      "/bin/bash",
      "-lc",
      options.command,
    ];
  } else if (platform === "win32") {
    assertWindowsCommandAllowed(options.command);
    mkdirSync(join(wsDir, ".lumi-tmp"), { recursive: true });
    sandboxMode = "windows-restricted-shell";
    cmd = "powershell.exe";
    args = [
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-Command",
      options.command,
    ];
  } else {
    sandboxMode = "posix-restricted-env";
    cmd = "/bin/bash";
    args = ["-lc", options.command];
  }

  const cleanEnv = buildCleanChildEnv(wsDir, platform);

  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(cmd, args, {
      cwd: wsDir,
      env: cleanEnv,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });

    let stdout = "";
    let stderr = "";
    let timedOut = false;

    const append = (cur: string, chunk: Buffer): string => {
      const next = cur + chunk.toString("utf8");
      if (Buffer.byteLength(next, "utf8") <= MAX_OUTPUT_BYTES) return next;
      return `${next.slice(0, MAX_OUTPUT_BYTES / 2)}\n...[output truncated]`;
    };

    child.stdout.on("data", (chunk: Buffer) => {
      stdout = append(stdout, chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr = append(stderr, chunk);
    });

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);

    const onAbort = () => {
      child.kill("SIGTERM");
    };
    options.signal?.addEventListener("abort", onAbort, { once: true });

    child.on("error", (err) => {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      rejectPromise(err);
    });

    child.on("close", (code) => {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      resolvePromise({
        exitCode: code,
        stdout,
        stderr,
        sandboxMode,
        sandboxedWithSeatbelt: sandboxMode === "macos-seatbelt",
        timedOut,
      });
    });
  });
}

/** 兼容别名 */
export const runSandboxedBash = runSandboxedShell;
