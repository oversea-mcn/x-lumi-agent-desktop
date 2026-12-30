import { createHash } from "node:crypto";
import { accessSync, constants, existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { buildEnrichedCliPath } from "./detect.ts";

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

/**
 * 确保传给子进程 `cwd` 的工作区目录真实存在且可访问。
 * 在 macOS 上如果用户还没选本地素材目录，或原目录被 macOS TCC 权限拦截/已删除，
 * 自动回退到应用专属目录 `~/.local/share/lumi-desktop/workspaces/<workspaceId>`，
 * 避免 `spawn(..., { cwd })` 直接抛 `ENOENT` / `EPERM` 导致对话启动失败。
 */
export function ensureSafeWorkspaceDir(workspaceDir: string, workspaceId: string): string {
  const trimmed = workspaceDir.trim();
  if (trimmed) {
    try {
      if (!existsSync(trimmed)) {
        mkdirSync(trimmed, { recursive: true });
      }
      accessSync(trimmed, constants.R_OK | constants.X_OK);
      return trimmed;
    } catch {
      // macOS TCC 或路径不可写时走应用托管目录兜底
    }
  }
  const safeId = workspaceId.replace(/[^a-zA-Z0-9_-]/g, "_") || "default";
  const fallback = join(homedir(), ".local", "share", "lumi-desktop", "workspaces", safeId);
  mkdirSync(fallback, { recursive: true });
  return fallback;
}

/**
 * 稳定作用域 MCP 名称（参考 Orca `scopeAntigravityAcpMcpServerName`）：
 * 仅保留字母数字下划线短横线，且长度 <= 48，避免不同 CLI/ACP 代理的命名校验拒绝。
 */
export function normalizeMcpServerKey(name: string, url?: string): string {
  const base = name
    .replace(/[^a-zA-Z0-9_-]/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 32);
  if (!url) return base || "lumi_mcp";
  const hash = createHash("sha256").update(`${name}:${url}`).digest("hex").slice(0, 6);
  return `${base || "mcp"}_${hash}`;
}
