import { type ChildProcess, spawn } from "node:child_process";
import type { EngineRunRequest, EngineRunResult, LumiAgentEngine } from "@lumi-desktop/engine-core";
import type { EngineKind, RuntimeOptionChoice, SessionRuntimeState } from "@lumi-desktop/shared";
import { AcpJsonRpcPeer } from "./acp-peer.ts";
import { detectInstalledCliEngines } from "./detect.ts";

/** 清理不该透传给外部 CLI 子进程的敏感环境变量，并按 Orca 经验禁掉 agy Windows 自动更新弹窗。 */
function buildCleanCliEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^(LUMI_.*(KEY|TOKEN|SECRET|COOKIE)|OPENROUTER_API_KEY|LUMIPATH_API_TOKEN)$/i.test(key)) {
      delete env[key];
    }
  }
  // 参考 Orca `antigravity-acp-launch-spec.ts`：禁止 agy 后台自动更新抢焦点/中途替换二进制
  env.AGY_CLI_DISABLE_AUTO_UPDATE = "true";
  return env;
}

/**
 * 解析 Claude Code `--output-format stream-json --verbose` 单行事件。
 */
export function parseClaudeStreamLine(line: string): {
  textDelta?: string;
  toolName?: string;
  resultText?: string;
  sessionId?: string;
} | null {
  try {
    const obj = JSON.parse(line) as Record<string, unknown>;
    const sessionId = typeof obj.session_id === "string" ? obj.session_id : undefined;
    if (obj.type === "assistant" && typeof obj.message === "object" && obj.message !== null) {
      const content = (obj.message as { content?: unknown }).content;
      if (Array.isArray(content)) {
        let text = "";
        let toolName: string | undefined;
        for (const block of content) {
          if (typeof block !== "object" || block === null) continue;
          const b = block as Record<string, unknown>;
          if (b.type === "text" && typeof b.text === "string") {
            text += b.text;
          } else if (b.type === "tool_use" && typeof b.name === "string") {
            toolName = b.name;
          }
        }
        if (text || toolName || sessionId) {
          return { textDelta: text || undefined, toolName, sessionId };
        }
      }
    }
    if (obj.type === "result" && typeof obj.result === "string") {
      return { resultText: obj.result, sessionId };
    }
    return sessionId ? { sessionId } : null;
  } catch {
    return null;
  }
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
    const toolName =
      typeof u.title === "string"
        ? u.title
        : typeof u.name === "string"
          ? u.name
          : typeof u.kind === "string"
            ? u.kind
            : "tool";
    return { toolCallId, toolName, toolStatus: "start" };
  }

  if (kind === "tool_call_update") {
    const status = typeof u.status === "string" ? u.status : "";
    if (status === "completed" || status === "failed" || status === "cancelled") {
      const toolCallId = typeof u.toolCallId === "string" ? u.toolCallId : undefined;
      const toolName = typeof u.title === "string" ? u.title : "tool";
      return {
        toolCallId,
        toolName,
        toolStatus: "end",
        toolError: status !== "completed",
        toolSummary: status === "completed" ? "已完成" : `状态：${status}`,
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

/**
 * Orca 同款外挂运行时引擎：
 * 1. 对支持标准 ACP 协议的代理（`agy acp`、`gemini --experimental-acp`、`claude-agent-acp`、`codex-acp`），
 *    维护按 Lumi `sessionId` 复用的**长驻 ACP JSON-RPC 2.0 进程**（多轮秒回、原生上下文记忆、`session/cancel` 中断）。
 * 2. 对尚未安装 ACP 适配器的 `claude` / `codex`，使用原生流式输出并透传 `--resume` 会话 ID。
 * 3. 在 WSL 模式下由 WSL 内部原生 Daemon 直接运行本类，不再做脆弱的 Windows 跨界命令行拼接。
 */
export class AcpCliEngine implements LumiAgentEngine {
  readonly kind: Exclude<EngineKind, "pi">;
  private readonly liveSessions = new Map<string, LiveAcpSession>();
  private readonly activeFallbackProcs = new Map<string, ChildProcess>();
  private readonly activeAcpTurns = new Map<string, LiveAcpSession>();
  private readonly claudeExternalSessions = new Map<string, string>();

  constructor(kind: Exclude<EngineKind, "pi">) {
    this.kind = kind;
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
    workspaceDir: string,
    spec: { command: string; args: string[] },
  ): Promise<LiveAcpSession> {
    const existing = this.liveSessions.get(sessionId);
    if (existing && !existing.peer.closed && existing.cwd === workspaceDir) {
      return existing;
    }
    if (existing) {
      this.disposeSession(sessionId);
    }

    const isWinCmd = process.platform === "win32" && /\.(cmd|bat)$/i.test(spec.command);
    const proc = spawn(spec.command, spec.args, {
      cwd: workspaceDir,
      stdio: ["pipe", "pipe", "pipe"],
      shell: isWinCmd,
      windowsHide: true,
      env: buildCleanCliEnv(),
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
        30_000,
      );

      const newRes = await peer.request<{
        sessionId?: string;
        configOptions?: AcpConfigOptionRaw[];
        models?: {
          currentModelId?: string;
          availableModels?: Array<{ modelId?: string; name?: string }>;
        };
      }>(
        "session/new",
        {
          cwd: workspaceDir,
          mcpServers: [],
        },
        30_000,
      );
      if (!newRes?.sessionId) {
        throw new Error("ACP session/new 未返回 sessionId");
      }

      const cfg = extractAcpConfigState(newRes.configOptions, newRes.models);
      const session: LiveAcpSession = {
        proc,
        peer,
        acpSessionId: newRes.sessionId,
        cwd: workspaceDir,
        systemPromptSent: false,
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

  async getSessionRuntimeState(
    sessionId: string,
    workspaceDir: string,
  ): Promise<SessionRuntimeState> {
    const existing = this.liveSessions.get(sessionId);
    if (existing && !existing.peer.closed) {
      return this.toRuntimeState(existing);
    }
    const detected = await detectInstalledCliEngines();
    const info = detected.find((d) => d.kind === this.kind);
    if (!info?.available || !info.resolvedPath) {
      return this.toRuntimeState(undefined);
    }
    const spec = this.getAcpSpawnSpec(info.resolvedPath);
    if (!spec) {
      return this.toRuntimeState(undefined);
    }
    const live = await this.getOrCreateAcpSession(sessionId, workspaceDir, spec);
    return this.toRuntimeState(live);
  }

  async setSessionConfig(
    sessionId: string,
    workspaceDir: string,
    patch: { model?: string; effort?: string },
  ): Promise<SessionRuntimeState> {
    const detected = await detectInstalledCliEngines();
    const info = detected.find((d) => d.kind === this.kind);
    if (!info?.available || !info.resolvedPath) {
      throw new Error(`当前环境未检测到 ${info?.label ?? this.kind}`);
    }
    const spec = this.getAcpSpawnSpec(info.resolvedPath);
    if (!spec) {
      throw new Error("当前运行时不支持动态切换模型配置");
    }
    const live = await this.getOrCreateAcpSession(sessionId, workspaceDir, spec);

    const applyOption = async (configId: string, value: string) => {
      const res = await live.peer.request<{ configOptions?: AcpConfigOptionRaw[] }>(
        "session/set_config_option",
        {
          sessionId: live.acpSessionId,
          configId,
          value,
        },
        15_000,
      );
      if (Array.isArray(res?.configOptions) && res.configOptions.length > 0) {
        const cfg = extractAcpConfigState(res.configOptions);
        live.modelConfigId = cfg.modelConfigId;
        live.effortConfigId = cfg.effortConfigId;
        live.currentModel = cfg.currentModel;
        live.models = cfg.models;
        live.currentEffort = cfg.currentEffort;
        live.efforts = cfg.efforts;
      }
    };

    if (patch.model) {
      await applyOption(live.modelConfigId, patch.model);
      live.currentModel = patch.model;
    }
    if (patch.effort) {
      await applyOption(live.effortConfigId, patch.effort);
      live.currentEffort = patch.effort;
    }

    return this.toRuntimeState(live);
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
      live = await this.getOrCreateAcpSession(request.sessionId, request.workspaceDir, spec);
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
      const res = await live.peer.request<{ stopReason?: string }>(
        "session/prompt",
        {
          sessionId: live.acpSessionId,
          prompt: [{ type: "text", text: textToSend }],
        },
        300_000,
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

    const prevClaudeSid = this.claudeExternalSessions.get(request.sessionId);
    const promptText =
      this.kind === "acp-claude" && prevClaudeSid
        ? request.prompt
        : `${request.systemPrompt}\n\n---\n用户需求：\n${request.prompt}`;

    let args: string[];
    let isJsonLines = false;
    if (this.kind === "acp-claude") {
      args = [
        "-p",
        "--output-format",
        "stream-json",
        "--verbose",
        ...(prevClaudeSid ? ["--resume", prevClaudeSid] : []),
        promptText,
      ];
      isJsonLines = true;
    } else if (this.kind === "acp-codex") {
      args = ["exec", "--json", promptText];
      isJsonLines = true;
    } else {
      args = ["-p", promptText];
    }

    const isWinCmd = process.platform === "win32" && /\.(cmd|bat)$/i.test(resolvedBinaryPath);
    return await new Promise<EngineRunResult>((resolvePromise) => {
      const proc = spawn(resolvedBinaryPath, args, {
        cwd: request.workspaceDir,
        stdio: ["ignore", "pipe", "pipe"],
        shell: isWinCmd,
        windowsHide: true,
        env: buildCleanCliEnv(),
      });
      this.activeFallbackProcs.set(request.runId, proc);

      let output = "";
      let errBuf = "";
      let lineBuf = "";
      let toolSeq = 0;

      const onAbort = () => proc.kill("SIGTERM");
      request.abortSignal.addEventListener("abort", onAbort, { once: true });

      const handleJsonLine = (rawLine: string) => {
        const trimmed = rawLine.trim();
        if (!trimmed) return;
        if (this.kind === "acp-claude") {
          const parsed = parseClaudeStreamLine(trimmed);
          if (!parsed) return;
          if (parsed.sessionId) {
            this.claudeExternalSessions.set(request.sessionId, parsed.sessionId);
          }
          if (parsed.toolName) {
            toolSeq += 1;
            const callId = `cli_tc_${toolSeq}`;
            request.onEvent({
              type: "tool_start",
              runId: request.runId,
              toolCallId: callId,
              toolName: parsed.toolName,
              args: {},
              at: Date.now(),
            });
            request.onEvent({
              type: "tool_end",
              runId: request.runId,
              toolCallId: callId,
              toolName: parsed.toolName,
              isError: false,
              summary: "已由 Claude Code 执行",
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
          } else if (parsed.resultText && !output) {
            output = parsed.resultText;
            request.onEvent({
              type: "text_delta",
              runId: request.runId,
              delta: parsed.resultText,
              at: Date.now(),
            });
          }
          return;
        }

        // Codex exec --json
        try {
          const obj = JSON.parse(trimmed) as {
            item?: { type?: string; text?: string };
            delta?: string;
          };
          const text =
            obj.delta ?? (obj.item?.type === "agent_message" ? obj.item.text : undefined);
          if (text) {
            output += text;
            request.onEvent({
              type: "text_delta",
              runId: request.runId,
              delta: text,
              at: Date.now(),
            });
          }
        } catch {
          // 忽略非 JSON 行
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
          resolvePromise({ assistantText: output, status: "cancelled" });
          return;
        }
        if (code !== 0 && !output.trim()) {
          resolvePromise({
            assistantText: output,
            status: "failed",
            errorMessage: errBuf.trim() || `${binaryName} 运行失败（退出码 ${code}）`,
          });
          return;
        }
        resolvePromise({ assistantText: output, status: "completed" });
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
