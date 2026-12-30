import { type ChildProcess, spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  EngineRunRequest,
  EngineRunResult,
  LumiAgentEngine,
  McpHttpServerConfig,
} from "@lumi-desktop/engine-core";
import type { EngineKind, RuntimeOptionChoice, SessionRuntimeState } from "@lumi-desktop/shared";
import { AcpJsonRpcPeer } from "./acp-peer.ts";
import { detectInstalledCliEngines } from "./detect.ts";
import { buildCleanCliEnv, ensureSafeWorkspaceDir, normalizeMcpServerKey } from "./env-utils.ts";
import {
  catalogToRuntimeState,
  getCachedEngineCatalog,
  saveCachedEngineCatalog,
} from "./model-catalog.ts";

const CLAUDE_NATIVE_MODELS: RuntimeOptionChoice[] = [
  { value: "default", name: "Claude Code（默认）" },
  { value: "claude-sonnet-4-6", name: "Claude Sonnet 4.6" },
  { value: "claude-opus-4-6", name: "Claude Opus 4.6" },
  { value: "claude-haiku-4-5", name: "Claude Haiku 4.5" },
];

const CLAUDE_NATIVE_EFFORTS: RuntimeOptionChoice[] = [
  { value: "low", name: "Low" },
  { value: "medium", name: "Med" },
  { value: "high", name: "High" },
  { value: "max", name: "Max" },
];

const CODEX_NATIVE_MODELS: RuntimeOptionChoice[] = [
  { value: "default", name: "Codex（默认）" },
  { value: "gpt-5.4", name: "GPT-5.4" },
  { value: "gpt-5.4-mini", name: "GPT-5.4 Mini" },
  { value: "gpt-5.3-codex", name: "GPT-5.3 Codex" },
  { value: "o3", name: "o3" },
];

const CODEX_NATIVE_EFFORTS: RuntimeOptionChoice[] = [
  { value: "low", name: "Low" },
  { value: "medium", name: "Med" },
  { value: "high", name: "High" },
  { value: "xhigh", name: "Extra" },
];

export interface ParsedNativeStreamEvent {
  textDelta?: string;
  thinkingDelta?: string;
  /** true 表示该文本为流式增量（partial）；false 表示完整 assistant 块（用于未收到 partial 时兜底）。 */
  isPartial?: boolean;
  toolCallId?: string;
  toolName?: string;
  toolStatus?: "start" | "end";
  toolError?: boolean;
  toolSummary?: string;
  resultText?: string;
  sessionId?: string;
  usageUsed?: number;
  usageWindow?: number;
  errorMessage?: string;
}

/**
 * 解析 Claude Code `--output-format stream-json --verbose --include-partial-messages` 单行事件。
 */
export function parseClaudeStreamLine(line: string): ParsedNativeStreamEvent | null {
  try {
    const obj = JSON.parse(line) as Record<string, unknown>;
    const sessionId = typeof obj.session_id === "string" ? obj.session_id : undefined;

    // 1. 真正的逐字流式增量（--include-partial-messages）
    if (obj.type === "stream_event" && typeof obj.event === "object" && obj.event !== null) {
      const ev = obj.event as Record<string, unknown>;
      if (ev.type === "content_block_delta" && typeof ev.delta === "object" && ev.delta !== null) {
        const delta = ev.delta as Record<string, unknown>;
        if (delta.type === "text_delta" && typeof delta.text === "string" && delta.text) {
          return { textDelta: delta.text, isPartial: true, sessionId };
        }
        if (
          delta.type === "thinking_delta" &&
          typeof delta.thinking === "string" &&
          delta.thinking
        ) {
          return { thinkingDelta: delta.thinking, isPartial: true, sessionId };
        }
      }
      return sessionId ? { sessionId } : null;
    }

    // 2. 完整 assistant 消息（工具调用 + 未启用 partial 时的兜底文本）
    if (obj.type === "assistant" && typeof obj.message === "object" && obj.message !== null) {
      const content = (obj.message as { content?: unknown }).content;
      if (Array.isArray(content)) {
        let text = "";
        let toolCallId: string | undefined;
        let toolName: string | undefined;
        for (const block of content) {
          if (typeof block !== "object" || block === null) continue;
          const b = block as Record<string, unknown>;
          if (b.type === "text" && typeof b.text === "string") {
            text += b.text;
          } else if (b.type === "tool_use" && typeof b.name === "string") {
            toolName = b.name;
            toolCallId = typeof b.id === "string" ? b.id : undefined;
          }
        }
        if (toolName) {
          return {
            textDelta: text || undefined,
            isPartial: false,
            toolCallId,
            toolName,
            toolStatus: "start",
            sessionId,
          };
        }
        if (text || sessionId) {
          return { textDelta: text || undefined, isPartial: false, sessionId };
        }
      }
    }

    // 3. 工具结果回传（标记工具结束）
    if (obj.type === "user" && typeof obj.message === "object" && obj.message !== null) {
      const content = (obj.message as { content?: unknown }).content;
      if (Array.isArray(content)) {
        for (const block of content) {
          if (typeof block !== "object" || block === null) continue;
          const b = block as Record<string, unknown>;
          if (b.type === "tool_result") {
            const toolCallId = typeof b.tool_use_id === "string" ? b.tool_use_id : undefined;
            const isError = b.is_error === true;
            return {
              toolCallId,
              toolStatus: "end",
              toolError: isError,
              toolSummary: isError ? "工具执行失败" : "已完成",
              sessionId,
            };
          }
        }
      }
    }

    // 4. 终态结果与上下文占用统计
    if (obj.type === "result") {
      const resultText = typeof obj.result === "string" ? obj.result : undefined;
      const isError = obj.is_error === true;
      let usageUsed: number | undefined;
      let usageWindow: number | undefined;

      const usage = obj.usage as Record<string, unknown> | undefined;
      if (usage && typeof usage === "object") {
        const input = typeof usage.input_tokens === "number" ? usage.input_tokens : 0;
        const cacheRead =
          typeof usage.cache_read_input_tokens === "number" ? usage.cache_read_input_tokens : 0;
        const cacheCreate =
          typeof usage.cache_creation_input_tokens === "number"
            ? usage.cache_creation_input_tokens
            : 0;
        const total = input + cacheRead + cacheCreate;
        if (total > 0) usageUsed = total;
      }

      const modelUsage = obj.modelUsage as Record<string, Record<string, unknown>> | undefined;
      if (modelUsage && typeof modelUsage === "object") {
        const first = Object.values(modelUsage)[0];
        if (first && typeof first.contextWindow === "number" && first.contextWindow > 0) {
          usageWindow = first.contextWindow;
        }
      }
      if (usageUsed !== undefined && usageWindow === undefined) {
        usageWindow = 200_000;
      }

      return {
        resultText,
        sessionId,
        usageUsed,
        usageWindow,
        errorMessage: isError ? (resultText ?? "Claude Code 执行失败") : undefined,
      };
    }

    return sessionId ? { sessionId } : null;
  } catch {
    return null;
  }
}

/**
 * 解析 Codex `exec --json` / `exec resume --json` 单行 JSONL 事件（对齐 Orca Codex 事件协议）。
 */
export function parseCodexStreamLine(line: string): ParsedNativeStreamEvent | null {
  try {
    const obj = JSON.parse(line) as Record<string, unknown>;
    const type = typeof obj.type === "string" ? obj.type : "";

    if (type === "thread.started" && typeof obj.thread_id === "string" && obj.thread_id) {
      return { sessionId: obj.thread_id };
    }

    if (type === "item.started" && typeof obj.item === "object" && obj.item !== null) {
      const item = obj.item as Record<string, unknown>;
      const itemType = typeof item.type === "string" ? item.type : "";
      const itemId = typeof item.id === "string" ? item.id : undefined;
      if (
        itemType === "command_execution" ||
        itemType === "mcp_tool_call" ||
        itemType === "file_change" ||
        itemType === "web_search"
      ) {
        const label =
          itemType === "command_execution" && typeof item.command === "string"
            ? item.command.slice(0, 80)
            : itemType === "mcp_tool_call" && typeof item.tool === "string"
              ? item.tool
              : itemType;
        return { toolCallId: itemId, toolName: label, toolStatus: "start" };
      }
      return null;
    }

    if (type === "item.completed" && typeof obj.item === "object" && obj.item !== null) {
      const item = obj.item as Record<string, unknown>;
      const itemType = typeof item.type === "string" ? item.type : "";
      const itemId = typeof item.id === "string" ? item.id : undefined;
      if (itemType === "agent_message" && typeof item.text === "string" && item.text) {
        return { textDelta: item.text, isPartial: true };
      }
      if (itemType === "reasoning" && typeof item.text === "string" && item.text) {
        return { thinkingDelta: item.text, isPartial: true };
      }
      if (
        itemType === "command_execution" ||
        itemType === "mcp_tool_call" ||
        itemType === "file_change" ||
        itemType === "web_search"
      ) {
        const exitCode = typeof item.exit_code === "number" ? item.exit_code : 0;
        const failed = item.status === "failed" || exitCode !== 0;
        const label =
          itemType === "command_execution" && typeof item.command === "string"
            ? item.command.slice(0, 80)
            : itemType === "mcp_tool_call" && typeof item.tool === "string"
              ? item.tool
              : itemType;
        return {
          toolCallId: itemId,
          toolName: label,
          toolStatus: "end",
          toolError: failed,
          toolSummary: failed ? `退出码 ${exitCode}` : "已完成",
        };
      }
      return null;
    }

    if (type === "turn.completed" && typeof obj.usage === "object" && obj.usage !== null) {
      const u = obj.usage as Record<string, unknown>;
      const input = typeof u.input_tokens === "number" ? u.input_tokens : 0;
      const output = typeof u.output_tokens === "number" ? u.output_tokens : 0;
      const total = input + output;
      if (total > 0) {
        return { usageUsed: total, usageWindow: 258_000 };
      }
      return null;
    }

    if (type === "turn.failed" || type === "error") {
      const errObj = obj.error as { message?: unknown } | undefined;
      const msg =
        (typeof errObj?.message === "string" && errObj.message) ||
        (typeof obj.message === "string" && obj.message) ||
        "Codex 执行失败";
      return { errorMessage: msg };
    }

    // 兼容老版 Codex delta 格式
    if (typeof obj.delta === "string" && obj.delta) {
      return { textDelta: obj.delta, isPartial: true };
    }

    return null;
  } catch {
    return null;
  }
}

/** 构造原生 Claude Code / Codex CLI 参数（统一通过 stdin 传 prompt，并挂载本地 Lumi MCP）。 */
export function buildNativeCliArgs(options: {
  kind: Exclude<EngineKind, "pi">;
  externalSessionId?: string;
  model?: string | null;
  effort?: string | null;
  mcpConfigPath?: string;
  mcpServers?: McpHttpServerConfig[];
  promptForPositionalFallback?: string;
}): { args: string[]; useStdin: boolean; isJsonLines: boolean } {
  const model = options.model && options.model !== "default" ? options.model : null;
  const effort = options.effort?.trim() || null;

  if (options.kind === "acp-claude") {
    const args = [
      "-p",
      "--output-format",
      "stream-json",
      "--verbose",
      "--include-partial-messages",
      "--permission-mode",
      "bypassPermissions",
    ];
    if (options.mcpConfigPath) args.push("--mcp-config", options.mcpConfigPath);
    if (model) args.push("--model", model);
    if (effort) args.push("--effort", effort);
    if (options.externalSessionId) {
      args.push("--resume", options.externalSessionId);
    }
    return { args, useStdin: true, isJsonLines: true };
  }

  if (options.kind === "acp-codex") {
    const args = options.externalSessionId
      ? ["exec", "resume", "--json", "--skip-git-repo-check", "--full-auto"]
      : ["exec", "--json", "--skip-git-repo-check", "--full-auto"];
    if (options.mcpServers && options.mcpServers.length > 0) {
      for (const srv of options.mcpServers) {
        const key = srv.name.replace(/[^a-zA-Z0-9_-]/g, "_");
        args.push(
          "-c",
          `mcp_servers.${key}.url="${srv.url}"`,
          "-c",
          `mcp_servers.${key}.http_headers.x-lumi-mcp-token="${srv.authToken}"`,
        );
      }
    }
    if (model) args.push("-m", model);
    if (effort) args.push("-c", `model_reasoning_effort="${effort}"`);
    if (options.externalSessionId) {
      args.push(options.externalSessionId, "-");
    } else {
      args.push("-");
    }
    return { args, useStdin: true, isJsonLines: true };
  }

  return {
    args: ["-p", options.promptForPositionalFallback ?? ""],
    useStdin: false,
    isJsonLines: false,
  };
}

const NEON_REPORTED_WINDOW = 1_048_576;
// 参考 Orca `antigravity-context-window.ts`：agy 上报 Neon 1M 窗口但实际按 512k 预算压缩
const NEON_WORKING_BUDGET = 512_000;

interface AcpConfigOptionRaw {
  id?: string;
  category?: string;
  currentValue?: string;
  options?: Array<{ value?: string; name?: string }>;
}

function extractAcpConfigState(
  configOptions: AcpConfigOptionRaw[] | undefined,
  fallbackModels?: {
    currentModelId?: string;
    availableModels?: Array<{ modelId?: string; name?: string }>;
  },
): {
  modelConfigId: string;
  effortConfigId: string;
  currentModel: string | null;
  models: RuntimeOptionChoice[];
  currentEffort: string | null;
  efforts: RuntimeOptionChoice[];
} {
  const opts = Array.isArray(configOptions) ? configOptions : [];
  const modelOpt = opts.find((o) => o.category === "model" || o.id === "model");
  const effortOpt = opts.find(
    (o) =>
      o.category === "thought_level" ||
      o.id === "thought_level" ||
      o.category === "effort" ||
      o.id === "effort",
  );

  const models: RuntimeOptionChoice[] =
    modelOpt?.options
      ?.filter((o): o is { value: string; name?: string } => typeof o.value === "string")
      .map((o) => ({ value: o.value, name: o.name ?? o.value })) ??
    fallbackModels?.availableModels
      ?.filter((m): m is { modelId: string; name?: string } => typeof m.modelId === "string")
      .map((m) => ({ value: m.modelId, name: m.name ?? m.modelId })) ??
    [];

  const efforts: RuntimeOptionChoice[] =
    effortOpt?.options
      ?.filter((o): o is { value: string; name?: string } => typeof o.value === "string")
      .map((o) => ({ value: o.value, name: o.name ?? o.value })) ?? [];

  return {
    modelConfigId: modelOpt?.id ?? "model",
    effortConfigId: effortOpt?.id ?? "thought_level",
    currentModel:
      modelOpt?.currentValue ?? fallbackModels?.currentModelId ?? models[0]?.value ?? null,
    models,
    currentEffort: effortOpt?.currentValue ?? efforts[0]?.value ?? null,
    efforts,
  };
}

/**
 * 规范化标准 ACP `session/update` 通知体（参考 Orca `acp-session-events.ts`）。
 */
export function parseAcpSessionUpdate(params: unknown): {
  textDelta?: string;
  thinkingDelta?: string;
  toolCallId?: string;
  toolName?: string;
  toolStatus?: "start" | "end";
  toolError?: boolean;
  toolSummary?: string;
  usageUsed?: number;
  usageSize?: number;
} | null {
  if (typeof params !== "object" || params === null) return null;
  const update = (params as { update?: unknown }).update;
  if (typeof update !== "object" || update === null) return null;
  const u = update as Record<string, unknown>;
  const kind = typeof u.sessionUpdate === "string" ? u.sessionUpdate : "";

  if (kind === "usage_update") {
    const used = typeof u.used === "number" && u.used >= 0 ? u.used : undefined;
    const size = typeof u.size === "number" && u.size > 0 ? u.size : undefined;
    if (used !== undefined && size !== undefined) {
      return { usageUsed: used, usageSize: size };
    }
    return null;
  }

  if (kind === "agent_message_chunk") {
    const content = u.content as { type?: string; text?: string } | undefined;
    if (content?.type === "text" && typeof content.text === "string" && content.text) {
      return { textDelta: content.text };
    }
    return null;
  }

  if (kind === "agent_thought_chunk") {
    const content = u.content as { type?: string; text?: string } | undefined;
    if (content?.type === "text" && typeof content.text === "string" && content.text) {
      return { thinkingDelta: content.text };
    }
    return null;
  }

  if (kind === "tool_call") {
    const toolCallId = typeof u.toolCallId === "string" ? u.toolCallId : undefined;
    const rawInput =
      typeof u.rawInput === "object" && u.rawInput !== null
        ? (u.rawInput as Record<string, unknown>)
        : undefined;
    // 参考 Orca `antigravity-dialect.ts`：规范化 Antigravity 工具字段（CommandLine / command_line / Path）
    const cmdLine =
      (typeof rawInput?.CommandLine === "string" && rawInput.CommandLine) ||
      (typeof rawInput?.command_line === "string" && rawInput.command_line) ||
      (typeof rawInput?.commandLine === "string" && rawInput.commandLine) ||
      (typeof rawInput?.command === "string" && rawInput.command) ||
      undefined;
    const baseTitle =
      typeof u.title === "string" && u.title
        ? u.title
        : typeof u.name === "string" && u.name
          ? u.name
          : typeof u.kind === "string" && u.kind
            ? u.kind
            : "tool";
    const toolName = cmdLine ? `${baseTitle}: ${cmdLine.slice(0, 72)}` : baseTitle;
    return { toolCallId, toolName, toolStatus: "start" };
  }

  if (kind === "tool_call_update") {
    const status = typeof u.status === "string" ? u.status : "";
    if (status === "completed" || status === "failed" || status === "cancelled") {
      const toolCallId = typeof u.toolCallId === "string" ? u.toolCallId : undefined;
      const toolName = typeof u.title === "string" && u.title ? u.title : "tool";
      const rawOutput =
        typeof u.rawOutput === "object" && u.rawOutput !== null
          ? (u.rawOutput as Record<string, unknown>)
          : undefined;
      const exitCode =
        typeof rawOutput?.exitCode === "number"
          ? rawOutput.exitCode
          : typeof rawOutput?.exit_code === "number"
            ? rawOutput.exit_code
            : undefined;
      const isErr = status !== "completed" || (exitCode !== undefined && exitCode !== 0);
      return {
        toolCallId,
        toolName,
        toolStatus: "end",
        toolError: isErr,
        toolSummary: isErr
          ? exitCode !== undefined
            ? `失败（退出码 ${exitCode}）`
            : `状态：${status}`
          : "已完成",
      };
    }
    return null;
  }

  return null;
}

interface LiveAcpSession {
  proc: ChildProcess;
  peer: AcpJsonRpcPeer;
  acpSessionId: string;
  cwd: string;
  mcpUrl: string | null;
  systemPromptSent: boolean;
  modelConfigId: string;
  effortConfigId: string;
  currentModel: string | null;
  models: RuntimeOptionChoice[];
  currentEffort: string | null;
  efforts: RuntimeOptionChoice[];
  contextUsedTokens: number;
  contextWindowTokens: number;
  onUpdate: ((params: unknown) => void) | null;
}

interface NativeSessionState {
  externalSessionId?: string;
  currentModel: string | null;
  currentEffort: string | null;
  contextUsedTokens: number;
  contextWindowTokens: number;
}

/**
 * Orca 同款外挂运行时引擎：
 * 1. 对支持标准 ACP 协议的代理（`agy acp`、`gemini --experimental-acp`、`claude-agent-acp`、`codex-acp`），
 *    维护按 Lumi `sessionId` 复用的**长驻 ACP JSON-RPC 2.0 进程**（多轮秒回、原生上下文记忆、`session/cancel` 中断）。
 * 2. 对原生安装的 `claude` / `codex` CLI，支持 stdin 传参、逐字流式输出、多轮会话续聊（`--resume` / `exec resume`）、
 *    非交互权限放行（`--permission-mode bypassPermissions` / `--full-auto --skip-git-repo-check`）、模型与 Effort 切换及上下文统计。
 * 3. 在 WSL 模式下由 WSL 内部原生 Daemon 直接运行本类，不再做脆弱的 Windows 跨界命令行拼接。
 */
export class AcpCliEngine implements LumiAgentEngine {
  readonly kind: Exclude<EngineKind, "pi">;
  private readonly liveSessions = new Map<string, LiveAcpSession>();
  private readonly inFlightSessionCreates = new Map<string, Promise<LiveAcpSession>>();
  private readonly desiredConfig = new Map<
    string,
    { model: string | null; effort: string | null }
  >();
  private readonly activeFallbackProcs = new Map<string, ChildProcess>();
  private readonly activeAcpTurns = new Map<string, LiveAcpSession>();
  private readonly nativeSessions = new Map<string, NativeSessionState>();
  private probeInFlight: Promise<SessionRuntimeState | null> | null = null;

  constructor(kind: Exclude<EngineKind, "pi">) {
    this.kind = kind;
  }

  private getOrInitNativeState(sessionId: string): NativeSessionState {
    const existing = this.nativeSessions.get(sessionId);
    if (existing) return existing;
    const created: NativeSessionState = {
      currentModel: "default",
      currentEffort: this.kind === "acp-claude" || this.kind === "acp-codex" ? "high" : null,
      contextUsedTokens: 0,
      contextWindowTokens: 0,
    };
    this.nativeSessions.set(sessionId, created);
    return created;
  }

  private toNativeRuntimeState(sessionId: string): SessionRuntimeState {
    const st = this.getOrInitNativeState(sessionId);
    const models =
      this.kind === "acp-claude"
        ? CLAUDE_NATIVE_MODELS
        : this.kind === "acp-codex"
          ? CODEX_NATIVE_MODELS
          : [];
    const efforts =
      this.kind === "acp-claude"
        ? CLAUDE_NATIVE_EFFORTS
        : this.kind === "acp-codex"
          ? CODEX_NATIVE_EFFORTS
          : [];
    const percent =
      st.contextWindowTokens > 0
        ? Math.min(100, Math.round((st.contextUsedTokens / st.contextWindowTokens) * 100))
        : 0;
    return {
      engineKind: this.kind,
      supportsSteer: false,
      currentModel: st.currentModel,
      models,
      currentEffort: st.currentEffort,
      efforts,
      contextUsedTokens: st.contextUsedTokens,
      contextWindowTokens: st.contextWindowTokens,
      contextPercent: percent,
    };
  }

  private getAcpSpawnSpec(binaryPath: string): { command: string; args: string[] } | null {
    if (this.kind === "acp-antigravity") {
      return { command: binaryPath, args: ["acp", "--dangerously-skip-permissions"] };
    }
    if (this.kind === "acp-gemini") {
      return { command: binaryPath, args: ["--experimental-acp"] };
    }
    if (/(claude-agent-acp|codex-acp)(\.(exe|cmd|bat))?$/i.test(binaryPath)) {
      return { command: binaryPath, args: [] };
    }
    return null;
  }

  private async getOrCreateAcpSession(
    sessionId: string,
    workspaceId: string,
    workspaceDir: string,
    spec: { command: string; args: string[] },
    mcpServersList?: McpHttpServerConfig[],
    externalSessionId?: string | null,
    onExternalSessionId?: (id: string) => void,
  ): Promise<LiveAcpSession> {
    const safeCwd = ensureSafeWorkspaceDir(workspaceDir, workspaceId);
    const existing = this.liveSessions.get(sessionId);
    const desiredFingerprint =
      mcpServersList && mcpServersList.length > 0
        ? mcpServersList.map((s) => `${s.name}=${s.url}`).join("|")
        : null;
    if (
      existing &&
      !existing.peer.closed &&
      existing.cwd === safeCwd &&
      (!desiredFingerprint || existing.mcpUrl === desiredFingerprint)
    ) {
      return existing;
    }
    const inflight = this.inFlightSessionCreates.get(sessionId);
    if (inflight) return inflight;

    const createPromise = this.createAcpSessionInternal(
      sessionId,
      safeCwd,
      desiredFingerprint,
      spec,
      mcpServersList,
      externalSessionId,
      onExternalSessionId,
    ).finally(() => {
      if (this.inFlightSessionCreates.get(sessionId) === createPromise) {
        this.inFlightSessionCreates.delete(sessionId);
      }
    });
    this.inFlightSessionCreates.set(sessionId, createPromise);
    return createPromise;
  }

  private async createAcpSessionInternal(
    sessionId: string,
    safeCwd: string,
    desiredFingerprint: string | null,
    spec: { command: string; args: string[] },
    mcpServersList?: McpHttpServerConfig[],
    externalSessionId?: string | null,
    onExternalSessionId?: (id: string) => void,
  ): Promise<LiveAcpSession> {
    const existing = this.liveSessions.get(sessionId);
    const desired = this.desiredConfig.get(sessionId);
    const prevModel = desired?.model ?? existing?.currentModel ?? null;
    const prevEffort = desired?.effort ?? existing?.currentEffort ?? null;
    const savedSessionId = existing?.acpSessionId ?? externalSessionId ?? null;
    if (existing) {
      this.disposeSession(sessionId);
    }

    const isWinCmd = process.platform === "win32" && /\.(cmd|bat)$/i.test(spec.command);
    const proc = spawn(spec.command, spec.args, {
      cwd: safeCwd,
      stdio: ["pipe", "pipe", "pipe"],
      shell: isWinCmd,
      windowsHide: true,
      env: buildCleanCliEnv(spec.command),
    });

    if (!proc.stdout || !proc.stdin) {
      proc.kill();
      throw new Error("无法建立 ACP stdio 通道");
    }

    let stderrTail = "";
    proc.stderr?.on("data", (chunk: Buffer) => {
      stderrTail = `${stderrTail}${chunk.toString("utf8")}`.slice(-2000);
    });

    let liveRef: LiveAcpSession | null = null;
    const peer = new AcpJsonRpcPeer(proc.stdout, proc.stdin, {
      onNotification: (method, params) => {
        if (method === "session/update") {
          liveRef?.onUpdate?.(params);
        }
      },
      onRequest: (method, params) => {
        // 标准 ACP 权限确认请求：按 Orca full-access 策略自动选择首个允许项避免死锁
        if (method === "session/request_permission") {
          const options = (params as { options?: Array<{ optionId?: string; kind?: string }> })
            ?.options;
          const preferred =
            options?.find((o) => o.kind === "allow_once" || o.kind === "allow_always") ??
            options?.[0];
          return {
            outcome: preferred?.optionId
              ? { outcome: "selected", optionId: preferred.optionId }
              : { outcome: "cancelled" },
          };
        }
        return {};
      },
      onClose: () => {
        if (this.liveSessions.get(sessionId)?.peer === peer) {
          this.liveSessions.delete(sessionId);
        }
      },
    });

    proc.on("exit", () => {
      peer.close(new Error(stderrTail.trim() || "ACP 进程已退出"));
    });

    try {
      await peer.request(
        "initialize",
        {
          protocolVersion: 1,
          clientInfo: { name: "lumi-desktop", version: "0.1.0" },
          clientCapabilities: {},
        },
        60_000,
      );

      const mcpServers = (mcpServersList ?? []).map((srv) => ({
        type: "http",
        name: normalizeMcpServerKey(srv.name, srv.url),
        url: srv.url,
        headers: [{ name: "x-lumi-mcp-token", value: srv.authToken }],
      }));

      type SessionOpenRes = {
        sessionId?: string;
        configOptions?: AcpConfigOptionRaw[];
        models?: {
          currentModelId?: string;
          availableModels?: Array<{ modelId?: string; name?: string }>;
        };
      };

      // 对齐 Orca `acp-structured-handshake.ts`：优先尝试 `session/load` 恢复持久化会话，失败再优雅回退 `session/new`
      let openRes: SessionOpenRes | null = null;
      let resumed = false;
      if (savedSessionId) {
        openRes = await peer
          .request<SessionOpenRes>(
            "session/load",
            {
              sessionId: savedSessionId,
              cwd: safeCwd,
              mcpServers,
            },
            30_000,
          )
          .catch(() => null);
        if (openRes) {
          resumed = true;
          if (!openRes.sessionId) openRes.sessionId = savedSessionId;
        }
      }

      if (!openRes?.sessionId) {
        openRes = await peer.request<SessionOpenRes>(
          "session/new",
          {
            cwd: safeCwd,
            mcpServers,
          },
          60_000,
        );
      }

      if (!openRes?.sessionId) {
        throw new Error("ACP session/new 未返回 sessionId");
      }

      const cfg = extractAcpConfigState(openRes.configOptions, openRes.models);
      if (cfg.models.length > 0) {
        saveCachedEngineCatalog({
          engineKind: this.kind,
          supportsSteer: false,
          models: cfg.models,
          efforts: cfg.efforts,
          defaultModel: cfg.currentModel,
          defaultEffort: cfg.currentEffort,
          updatedAt: Date.now(),
        });
      }
      const session: LiveAcpSession = {
        proc,
        peer,
        acpSessionId: openRes.sessionId,
        cwd: safeCwd,
        mcpUrl: desiredFingerprint,
        systemPromptSent: resumed,
        modelConfigId: cfg.modelConfigId,
        effortConfigId: cfg.effortConfigId,
        currentModel: cfg.currentModel,
        models: cfg.models,
        currentEffort: cfg.currentEffort,
        efforts: cfg.efforts,
        contextUsedTokens: 0,
        contextWindowTokens: 0,
        onUpdate: null,
      };
      liveRef = session;
      this.liveSessions.set(sessionId, session);
      onExternalSessionId?.(session.acpSessionId);

      // 若之前用户在下拉框切过模型或 Effort，重建挂入 MCP 的会话后自动恢复用户的选择
      if (prevModel && prevModel !== session.currentModel) {
        await peer
          .request(
            "session/set_config_option",
            { sessionId: session.acpSessionId, configId: session.modelConfigId, value: prevModel },
            10_000,
          )
          .then(() => {
            session.currentModel = prevModel;
          })
          .catch(() => undefined);
      }
      if (prevEffort && prevEffort !== session.currentEffort) {
        await peer
          .request(
            "session/set_config_option",
            {
              sessionId: session.acpSessionId,
              configId: session.effortConfigId,
              value: prevEffort,
            },
            10_000,
          )
          .then(() => {
            session.currentEffort = prevEffort;
          })
          .catch(() => undefined);
      }

      return session;
    } catch (err) {
      peer.close(err instanceof Error ? err : new Error(String(err)));
      proc.kill("SIGTERM");
      throw new Error(stderrTail.trim() || (err instanceof Error ? err.message : String(err)));
    }
  }

  private disposeSession(sessionId: string): void {
    const existing = this.liveSessions.get(sessionId);
    if (!existing) return;
    this.liveSessions.delete(sessionId);
    existing.onUpdate = null;
    existing.peer.close();
    existing.proc.kill("SIGTERM");
  }

  private toRuntimeState(live: LiveAcpSession | undefined): SessionRuntimeState {
    const used = live?.contextUsedTokens ?? 0;
    const rawWindow = live?.contextWindowTokens ?? 0;
    const adjustedWindow =
      this.kind === "acp-antigravity" &&
      rawWindow === NEON_REPORTED_WINDOW &&
      live?.currentModel === "gemini-4-neon"
        ? NEON_WORKING_BUDGET
        : rawWindow;
    const percent =
      adjustedWindow > 0 ? Math.min(100, Math.round((used / adjustedWindow) * 100)) : 0;

    return {
      engineKind: this.kind,
      supportsSteer: false,
      currentModel: live?.currentModel ?? null,
      models: live?.models ?? [],
      currentEffort: live?.currentEffort ?? null,
      efforts: live?.efforts ?? [],
      contextUsedTokens: used,
      contextWindowTokens: adjustedWindow,
      contextPercent: percent,
    };
  }

  async probeModelCatalog(opts?: {
    refresh?: boolean;
    workspaceDir?: string;
  }): Promise<SessionRuntimeState | null> {
    if (!opts?.refresh) {
      const cached = getCachedEngineCatalog(this.kind);
      if (cached) return catalogToRuntimeState(cached);
    }
    if (this.probeInFlight) return this.probeInFlight;

    this.probeInFlight = (async (): Promise<SessionRuntimeState | null> => {
      const detected = await detectInstalledCliEngines({ refresh: opts?.refresh });
      const info = detected.find((d) => d.kind === this.kind);
      if (!info?.available || !info.resolvedPath) return null;
      const spec = this.getAcpSpawnSpec(info.resolvedPath);
      if (!spec) {
        return this.toNativeRuntimeState("__probe__");
      }

      const safeCwd = ensureSafeWorkspaceDir(opts?.workspaceDir || process.cwd(), "probe");
      const isWinCmd = process.platform === "win32" && /\.(cmd|bat)$/i.test(spec.command);
      const proc = spawn(spec.command, spec.args, {
        cwd: safeCwd,
        stdio: ["pipe", "pipe", "pipe"],
        shell: isWinCmd,
        windowsHide: true,
        env: buildCleanCliEnv(spec.command),
      });
      if (!proc.stdout || !proc.stdin) {
        proc.kill();
        return null;
      }
      const peer = new AcpJsonRpcPeer(proc.stdout, proc.stdin, {});
      try {
        await peer.request(
          "initialize",
          {
            protocolVersion: 1,
            clientInfo: { name: "lumi-desktop", version: "0.1.0" },
            clientCapabilities: {},
          },
          30_000,
        );
        const openRes = await peer.request<{
          sessionId?: string;
          configOptions?: AcpConfigOptionRaw[];
          models?: {
            currentModelId?: string;
            availableModels?: Array<{ modelId?: string; name?: string }>;
          };
        }>("session/new", { cwd: safeCwd, mcpServers: [] }, 30_000);
        const cfg = extractAcpConfigState(openRes?.configOptions, openRes?.models);
        if (cfg.models.length > 0) {
          const entry = {
            engineKind: this.kind,
            supportsSteer: false,
            models: cfg.models,
            efforts: cfg.efforts,
            defaultModel: cfg.currentModel,
            defaultEffort: cfg.currentEffort,
            updatedAt: Date.now(),
          };
          saveCachedEngineCatalog(entry);
          return catalogToRuntimeState(entry);
        }
        return null;
      } catch {
        const cached = getCachedEngineCatalog(this.kind);
        return cached ? catalogToRuntimeState(cached) : null;
      } finally {
        peer.close();
        proc.kill("SIGTERM");
      }
    })().finally(() => {
      this.probeInFlight = null;
    });

    return this.probeInFlight;
  }

  async getSessionRuntimeState(
    sessionId: string,
    workspaceDir: string,
  ): Promise<SessionRuntimeState> {
    const existing = this.liveSessions.get(sessionId);
    if (existing && !existing.peer.closed) {
      return this.toRuntimeState(existing);
    }
    const desired = this.desiredConfig.get(sessionId);
    const cached = getCachedEngineCatalog(this.kind);
    if (cached) {
      return catalogToRuntimeState(cached, desired);
    }
    const detected = await detectInstalledCliEngines();
    const info = detected.find((d) => d.kind === this.kind);
    if (!info?.available || !info.resolvedPath) {
      return this.toRuntimeState(undefined);
    }
    const spec = this.getAcpSpawnSpec(info.resolvedPath);
    if (!spec) {
      return this.toNativeRuntimeState(sessionId);
    }
    // 首次无缓存时走轻量目录探针（零 MCP、探测完落盘供后续秒读），绝不残留多余会话进程
    const probed = await this.probeModelCatalog({ workspaceDir });
    const fresh = getCachedEngineCatalog(this.kind);
    if (fresh) return catalogToRuntimeState(fresh, desired);
    return probed ?? this.toRuntimeState(undefined);
  }

  async setSessionConfig(
    sessionId: string,
    workspaceDir: string,
    patch: { model?: string; effort?: string },
  ): Promise<SessionRuntimeState> {
    const prev = this.desiredConfig.get(sessionId) ?? { model: null, effort: null };
    const next = {
      model: patch.model !== undefined ? patch.model : prev.model,
      effort: patch.effort !== undefined ? patch.effort : prev.effort,
    };
    this.desiredConfig.set(sessionId, next);

    const existing = this.liveSessions.get(sessionId);
    if (existing && !existing.peer.closed) {
      const applyOption = async (configId: string, value: string) => {
        const res = await existing.peer.request<{ configOptions?: AcpConfigOptionRaw[] }>(
          "session/set_config_option",
          {
            sessionId: existing.acpSessionId,
            configId,
            value,
          },
          15_000,
        );
        if (Array.isArray(res?.configOptions) && res.configOptions.length > 0) {
          const cfg = extractAcpConfigState(res.configOptions);
          existing.modelConfigId = cfg.modelConfigId;
          existing.effortConfigId = cfg.effortConfigId;
          existing.currentModel = cfg.currentModel;
          existing.models = cfg.models;
          existing.currentEffort = cfg.currentEffort;
          existing.efforts = cfg.efforts;
          if (cfg.models.length > 0) {
            saveCachedEngineCatalog({
              engineKind: this.kind,
              supportsSteer: false,
              models: cfg.models,
              efforts: cfg.efforts,
              defaultModel: cfg.currentModel,
              defaultEffort: cfg.currentEffort,
              updatedAt: Date.now(),
            });
          }
        }
      };

      if (patch.model) {
        await applyOption(existing.modelConfigId, patch.model);
        existing.currentModel = patch.model;
      }
      if (patch.effort) {
        await applyOption(existing.effortConfigId, patch.effort);
        existing.currentEffort = patch.effort;
      }
      return this.toRuntimeState(existing);
    }

    const detected = await detectInstalledCliEngines();
    const info = detected.find((d) => d.kind === this.kind);
    if (!info?.available || !info.resolvedPath) {
      throw new Error(`当前环境未检测到 ${info?.label ?? this.kind}`);
    }
    const spec = this.getAcpSpawnSpec(info.resolvedPath);
    if (!spec) {
      const nativeState = this.getOrInitNativeState(sessionId);
      if (patch.model !== undefined) nativeState.currentModel = patch.model;
      if (patch.effort !== undefined) nativeState.currentEffort = patch.effort;
      return this.toNativeRuntimeState(sessionId);
    }

    // 延迟启动：未发消息前不冷启 ACP 进程，直接写入 desiredConfig 并秒回目录状态
    const cached = getCachedEngineCatalog(this.kind);
    if (cached) {
      return catalogToRuntimeState(cached, next);
    }
    const probed = await this.probeModelCatalog({ workspaceDir });
    const fresh = getCachedEngineCatalog(this.kind);
    if (fresh) return catalogToRuntimeState(fresh, next);
    return (
      probed ?? {
        ...this.toRuntimeState(undefined),
        currentModel: next.model,
        currentEffort: next.effort,
      }
    );
  }

  async runTurn(request: EngineRunRequest): Promise<EngineRunResult> {
    const detected = await detectInstalledCliEngines();
    const info = detected.find((d) => d.kind === this.kind);
    if (!info?.available || !info.resolvedPath) {
      return {
        assistantText: "",
        status: "failed",
        errorMessage: `当前环境未检测到 ${info?.label ?? this.kind}`,
      };
    }

    const acpSpec = this.getAcpSpawnSpec(info.resolvedPath);
    if (acpSpec) {
      return this.runPersistentAcpTurn(request, acpSpec);
    }
    return this.runStreamingFallbackTurn(request, info.resolvedPath, info.binary);
  }

  private async runPersistentAcpTurn(
    request: EngineRunRequest,
    spec: { command: string; args: string[] },
  ): Promise<EngineRunResult> {
    request.onEvent({
      type: "run_started",
      runId: request.runId,
      engineKind: this.kind,
      at: Date.now(),
    });

    let live: LiveAcpSession;
    try {
      live = await this.getOrCreateAcpSession(
        request.sessionId,
        request.workspaceId,
        request.workspaceDir,
        spec,
        request.mcpServers,
        request.externalSessionId,
        request.onExternalSessionId,
      );
    } catch (err) {
      return {
        assistantText: "",
        status: "failed",
        errorMessage: err instanceof Error ? err.message : String(err),
      };
    }

    this.activeAcpTurns.set(request.runId, live);
    let output = "";
    let toolSeq = 0;

    live.onUpdate = (params) => {
      const parsed = parseAcpSessionUpdate(params);
      if (!parsed) return;
      if (parsed.usageUsed !== undefined && parsed.usageSize !== undefined) {
        live.contextUsedTokens = parsed.usageUsed;
        live.contextWindowTokens = parsed.usageSize;
        const st = this.toRuntimeState(live);
        request.onEvent({
          type: "usage_update",
          runId: request.runId,
          usedTokens: st.contextUsedTokens,
          windowTokens: st.contextWindowTokens,
          percent: st.contextPercent,
          at: Date.now(),
        });
      }
      if (parsed.textDelta) {
        output += parsed.textDelta;
        request.onEvent({
          type: "text_delta",
          runId: request.runId,
          delta: parsed.textDelta,
          at: Date.now(),
        });
      }
      if (parsed.thinkingDelta) {
        request.onEvent({
          type: "thinking_delta",
          runId: request.runId,
          delta: parsed.thinkingDelta,
          at: Date.now(),
        });
      }
      if (parsed.toolStatus === "start") {
        toolSeq += 1;
        request.onEvent({
          type: "tool_start",
          runId: request.runId,
          toolCallId: parsed.toolCallId ?? `acp_tc_${toolSeq}`,
          toolName: parsed.toolName ?? "tool",
          args: {},
          at: Date.now(),
        });
      } else if (parsed.toolStatus === "end") {
        request.onEvent({
          type: "tool_end",
          runId: request.runId,
          toolCallId: parsed.toolCallId ?? `acp_tc_${toolSeq}`,
          toolName: parsed.toolName ?? "tool",
          isError: Boolean(parsed.toolError),
          summary: parsed.toolSummary ?? "已完成",
          at: Date.now(),
        });
      }
    };

    const onAbort = () => {
      void live.peer
        .notify("session/cancel", { sessionId: live.acpSessionId })
        .catch(() => undefined);
    };
    request.abortSignal.addEventListener("abort", onAbort, { once: true });

    const textToSend = live.systemPromptSent
      ? request.prompt
      : `${request.systemPrompt}\n\n---\n用户需求：\n${request.prompt}`;

    try {
      // 传 0 禁用固定总时长死超时，避免长视频/深度研究任务跑满 5 分钟被强杀（可随时通过 abort/cancel 中断）
      const res = await live.peer.request<{ stopReason?: string }>(
        "session/prompt",
        {
          sessionId: live.acpSessionId,
          prompt: [{ type: "text", text: textToSend }],
        },
        0,
      );
      live.systemPromptSent = true;
      if (request.abortSignal.aborted || res?.stopReason === "cancelled") {
        return {
          assistantText: output,
          status: "cancelled",
          externalSessionId: live.acpSessionId,
        };
      }
      return {
        assistantText: output,
        status: "completed",
        externalSessionId: live.acpSessionId,
      };
    } catch (err) {
      if (request.abortSignal.aborted) {
        return { assistantText: output, status: "cancelled" };
      }
      return {
        assistantText: output,
        status: "failed",
        errorMessage: err instanceof Error ? err.message : String(err),
      };
    } finally {
      live.onUpdate = null;
      this.activeAcpTurns.delete(request.runId);
      request.abortSignal.removeEventListener("abort", onAbort);
    }
  }

  private async runStreamingFallbackTurn(
    request: EngineRunRequest,
    resolvedBinaryPath: string,
    binaryName: string,
  ): Promise<EngineRunResult> {
    request.onEvent({
      type: "run_started",
      runId: request.runId,
      engineKind: this.kind,
      at: Date.now(),
    });

    const nativeState = this.getOrInitNativeState(request.sessionId);
    const hasPrevSession = Boolean(nativeState.externalSessionId);
    const promptText = hasPrevSession
      ? request.prompt
      : `${request.systemPrompt}\n\n---\n用户需求：\n${request.prompt}`;

    let claudeMcpConfigPath: string | undefined;
    if (this.kind === "acp-claude" && request.mcpServers && request.mcpServers.length > 0) {
      try {
        const safeSid = request.sessionId.replace(/[^a-zA-Z0-9_-]/g, "_");
        claudeMcpConfigPath = join(tmpdir(), `lumi-mcp-${safeSid}.json`);
        const serversMap: Record<
          string,
          { type: "http"; url: string; headers: Record<string, string> }
        > = {};
        for (const srv of request.mcpServers) {
          serversMap[srv.name] = {
            type: "http",
            url: srv.url,
            headers: { "x-lumi-mcp-token": srv.authToken },
          };
        }
        writeFileSync(claudeMcpConfigPath, JSON.stringify({ mcpServers: serversMap }, null, 2), {
          mode: 0o600,
        });
      } catch {
        claudeMcpConfigPath = undefined;
      }
    }

    const { args, useStdin, isJsonLines } = buildNativeCliArgs({
      kind: this.kind,
      externalSessionId: nativeState.externalSessionId,
      model: nativeState.currentModel,
      effort: nativeState.currentEffort,
      mcpConfigPath: claudeMcpConfigPath,
      mcpServers: request.mcpServers,
      promptForPositionalFallback: promptText,
    });

    const isWinCmd = process.platform === "win32" && /\.(cmd|bat)$/i.test(resolvedBinaryPath);
    return await new Promise<EngineRunResult>((resolvePromise) => {
      const proc = spawn(resolvedBinaryPath, args, {
        cwd: request.workspaceDir,
        stdio: [useStdin ? "pipe" : "ignore", "pipe", "pipe"],
        shell: isWinCmd,
        windowsHide: true,
        env: buildCleanCliEnv(resolvedBinaryPath),
      });
      this.activeFallbackProcs.set(request.runId, proc);

      if (useStdin && proc.stdin) {
        proc.stdin.on("error", () => undefined);
        proc.stdin.write(promptText);
        proc.stdin.end();
      }

      let output = "";
      let receivedPartialText = false;
      let errBuf = "";
      let parsedError: string | undefined;
      let lineBuf = "";
      let toolSeq = 0;
      const openTools = new Map<string, string>();

      const onAbort = () => proc.kill("SIGTERM");
      request.abortSignal.addEventListener("abort", onAbort, { once: true });

      const emitParsed = (parsed: ParsedNativeStreamEvent | null) => {
        if (!parsed) return;
        if (parsed.sessionId) {
          nativeState.externalSessionId = parsed.sessionId;
        }
        if (parsed.errorMessage) {
          parsedError = parsed.errorMessage;
        }
        if (parsed.usageUsed !== undefined && parsed.usageWindow !== undefined) {
          nativeState.contextUsedTokens = parsed.usageUsed;
          nativeState.contextWindowTokens = parsed.usageWindow;
          const st = this.toNativeRuntimeState(request.sessionId);
          request.onEvent({
            type: "usage_update",
            runId: request.runId,
            usedTokens: st.contextUsedTokens,
            windowTokens: st.contextWindowTokens,
            percent: st.contextPercent,
            at: Date.now(),
          });
        }
        if (parsed.thinkingDelta) {
          request.onEvent({
            type: "thinking_delta",
            runId: request.runId,
            delta: parsed.thinkingDelta,
            at: Date.now(),
          });
        }
        if (parsed.toolStatus === "start") {
          toolSeq += 1;
          const callId = parsed.toolCallId ?? `cli_tc_${toolSeq}`;
          const name = parsed.toolName ?? "tool";
          openTools.set(callId, name);
          request.onEvent({
            type: "tool_start",
            runId: request.runId,
            toolCallId: callId,
            toolName: name,
            args: {},
            at: Date.now(),
          });
        } else if (parsed.toolStatus === "end") {
          const callId = parsed.toolCallId ?? `cli_tc_${toolSeq}`;
          const name = parsed.toolName ?? openTools.get(callId) ?? "tool";
          openTools.delete(callId);
          request.onEvent({
            type: "tool_end",
            runId: request.runId,
            toolCallId: callId,
            toolName: name,
            isError: Boolean(parsed.toolError),
            summary: parsed.toolSummary ?? "已完成",
            at: Date.now(),
          });
        }
        if (parsed.textDelta) {
          if (parsed.isPartial) {
            receivedPartialText = true;
            output += parsed.textDelta;
            request.onEvent({
              type: "text_delta",
              runId: request.runId,
              delta: parsed.textDelta,
              at: Date.now(),
            });
          } else if (!receivedPartialText) {
            output += parsed.textDelta;
            request.onEvent({
              type: "text_delta",
              runId: request.runId,
              delta: parsed.textDelta,
              at: Date.now(),
            });
          }
        } else if (parsed.resultText && !output && !parsed.errorMessage) {
          output = parsed.resultText;
          request.onEvent({
            type: "text_delta",
            runId: request.runId,
            delta: parsed.resultText,
            at: Date.now(),
          });
        }
      };

      const handleJsonLine = (rawLine: string) => {
        const trimmed = rawLine.trim();
        if (!trimmed) return;
        if (this.kind === "acp-claude") {
          emitParsed(parseClaudeStreamLine(trimmed));
          return;
        }
        if (this.kind === "acp-codex") {
          emitParsed(parseCodexStreamLine(trimmed));
        }
      };

      proc.stdout?.on("data", (chunk: Buffer) => {
        const str = chunk.toString("utf8");
        if (!isJsonLines) {
          output += str;
          request.onEvent({
            type: "text_delta",
            runId: request.runId,
            delta: str,
            at: Date.now(),
          });
          return;
        }
        lineBuf += str;
        const lines = lineBuf.split(/\r?\n/);
        lineBuf = lines.pop() ?? "";
        for (const l of lines) handleJsonLine(l);
      });

      proc.stderr?.on("data", (chunk: Buffer) => {
        errBuf += chunk.toString("utf8");
      });

      proc.on("error", (err) => {
        request.abortSignal.removeEventListener("abort", onAbort);
        this.activeFallbackProcs.delete(request.runId);
        resolvePromise({
          assistantText: output,
          status: "failed",
          errorMessage: err.message,
        });
      });

      proc.on("close", (code) => {
        if (isJsonLines && lineBuf.trim()) handleJsonLine(lineBuf);
        request.abortSignal.removeEventListener("abort", onAbort);
        this.activeFallbackProcs.delete(request.runId);
        if (request.abortSignal.aborted) {
          resolvePromise({
            assistantText: output,
            status: "cancelled",
            externalSessionId: nativeState.externalSessionId,
          });
          return;
        }
        if (parsedError || (code !== 0 && !output.trim())) {
          resolvePromise({
            assistantText: output,
            status: "failed",
            errorMessage:
              parsedError || errBuf.trim() || `${binaryName} 运行失败（退出码 ${code}）`,
            externalSessionId: nativeState.externalSessionId,
          });
          return;
        }
        resolvePromise({
          assistantText: output,
          status: "completed",
          externalSessionId: nativeState.externalSessionId,
        });
      });
    });
  }

  async cancel(runId: string): Promise<void> {
    const live = this.activeAcpTurns.get(runId);
    if (live) {
      await live.peer
        .notify("session/cancel", { sessionId: live.acpSessionId })
        .catch(() => undefined);
      return;
    }
    const proc = this.activeFallbackProcs.get(runId);
    if (proc) proc.kill("SIGTERM");
  }
}
