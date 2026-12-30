import {
  type McpServerConfig,
  type Options,
  type Query,
  query,
  type SDKMessage,
  type SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import type {
  EngineRunRequest,
  EngineRunResult,
  LumiAgentEngine,
  McpHttpServerConfig,
} from "@lumi-desktop/engine-core";
import type { RuntimeOptionChoice, SessionRuntimeState } from "@lumi-desktop/shared";
import { detectInstalledCliEngines } from "./detect.ts";
import { buildCleanCliEnv, ensureSafeWorkspaceDir, normalizeMcpServerKey } from "./env-utils.ts";
import {
  catalogToRuntimeState,
  getCachedEngineCatalog,
  saveCachedEngineCatalog,
} from "./model-catalog.ts";

const FALLBACK_CLAUDE_MODELS: RuntimeOptionChoice[] = [
  { value: "default", name: "Claude Code（默认）" },
  { value: "sonnet", name: "Claude Sonnet" },
  { value: "opus", name: "Claude Opus" },
  { value: "haiku", name: "Claude Haiku" },
];

const CLAUDE_EFFORTS: RuntimeOptionChoice[] = [
  { value: "low", name: "Low" },
  { value: "medium", name: "Med" },
  { value: "high", name: "High" },
  { value: "max", name: "Max" },
];

type ClaudeEffort = "low" | "medium" | "high" | "xhigh" | "max";

interface AsyncMessageQueue {
  messages: AsyncIterable<SDKUserMessage>;
  push(msg: SDKUserMessage): void;
  close(): void;
}

/** Orca 同款 `createClaudeUserMessageQueue`：驱动持久双向 stream-json 会话的异步输入流。 */
export function createClaudeUserMessageQueue(): AsyncMessageQueue {
  const buffered: SDKUserMessage[] = [];
  const waiters: Array<(result: IteratorResult<SDKUserMessage>) => void> = [];
  let closed = false;

  return {
    push(msg) {
      if (closed) return;
      const waiter = waiters.shift();
      if (waiter) {
        waiter({ value: msg, done: false });
      } else {
        buffered.push(msg);
      }
    },
    close() {
      if (closed) return;
      closed = true;
      while (waiters.length > 0) {
        const waiter = waiters.shift();
        waiter?.({ value: undefined, done: true });
      }
    },
    messages: {
      [Symbol.asyncIterator]() {
        return {
          next(): Promise<IteratorResult<SDKUserMessage>> {
            if (buffered.length > 0) {
              const value = buffered.shift() as SDKUserMessage;
              return Promise.resolve({ value, done: false });
            }
            if (closed) {
              return Promise.resolve({ value: undefined, done: true });
            }
            return new Promise<IteratorResult<SDKUserMessage>>((resolve) => {
              waiters.push(resolve);
            });
          },
          return(): Promise<IteratorResult<SDKUserMessage>> {
            closed = true;
            return Promise.resolve({ value: undefined, done: true });
          },
        };
      },
    },
  };
}

/** 构造官方 SDK 原生 `mcpServers` 映射（经 stdin 握手传输，凭据不落临时文件、不进命令行）。 */
export function buildClaudeSdkMcpServers(
  mcpServers?: McpHttpServerConfig[],
): Record<string, McpServerConfig> | undefined {
  if (!mcpServers || mcpServers.length === 0) return undefined;
  const out: Record<string, McpServerConfig> = {};
  for (const srv of mcpServers) {
    out[normalizeMcpServerKey(srv.name)] = {
      type: "http",
      url: srv.url,
      headers: { "x-lumi-mcp-token": srv.authToken },
    };
  }
  return out;
}

interface ActiveClaudeTurn {
  runId: string;
  output: string;
  receivedPartial: boolean;
  aborted: boolean;
  onEvent: EngineRunRequest["onEvent"];
  onExternalSessionId?: (id: string) => void;
  resolve: (result: EngineRunResult) => void;
  openTools: Map<string, string>;
  toolSeq: number;
}

interface LiveClaudeSession {
  q: Query;
  queue: AsyncMessageQueue;
  cwd: string;
  mcpFingerprint: string | null;
  claudeSessionId: string | null;
  systemPromptSent: boolean;
  models: RuntimeOptionChoice[];
  currentModel: string | null;
  currentEffort: string | null;
  contextUsedTokens: number;
  contextWindowTokens: number;
  activeTurn: ActiveClaudeTurn | null;
  closed: boolean;
  stderrTail: string;
}

function normalizeEffort(val: string | null | undefined): ClaudeEffort | undefined {
  if (val === "low" || val === "medium" || val === "high" || val === "xhigh" || val === "max") {
    return val;
  }
  return undefined;
}

/**
 * Orca 同款 Claude Code 底层引擎：直接基于官方 `@anthropic-ai/claude-agent-sdk`。
 * - 每会话复用一个长驻双向 stream-json `Query` 进程，使用用户本机已安装的 `claude` 可执行文件与登录态；
 * - 原生通过 stdin 注入 `mcpServers`（不写临时文件）、支持 `--resume` 跨重启续聊；
 * - 实时读取 `supportedModels()`、动态 `setModel()`、原生 `interrupt()` 与逐字流式增量输出。
 */
export class ClaudeSdkEngine implements LumiAgentEngine {
  readonly kind = "acp-claude" as const;
  private readonly liveSessions = new Map<string, LiveClaudeSession>();
  private readonly activeRunToSession = new Map<string, LiveClaudeSession>();
  private readonly desiredConfig = new Map<
    string,
    { model: string | null; effort: string | null }
  >();
  private probeInFlight: Promise<SessionRuntimeState | null> | null = null;

  private toRuntimeState(sessionId: string, live?: LiveClaudeSession): SessionRuntimeState {
    const desired = this.desiredConfig.get(sessionId);
    const cached = getCachedEngineCatalog("acp-claude");
    const models =
      live && live.models.length > 0
        ? live.models
        : cached && cached.models.length > 0
          ? cached.models
          : FALLBACK_CLAUDE_MODELS;
    const used = live?.contextUsedTokens ?? 0;
    const win = live?.contextWindowTokens ?? 0;
    const percent = win > 0 ? Math.min(100, Math.round((used / win) * 100)) : 0;

    return {
      engineKind: "acp-claude",
      supportsSteer: false,
      currentModel:
        live?.currentModel ??
        desired?.model ??
        cached?.defaultModel ??
        models[0]?.value ??
        "default",
      models,
      currentEffort: live?.currentEffort ?? desired?.effort ?? cached?.defaultEffort ?? "high",
      efforts: CLAUDE_EFFORTS,
      contextUsedTokens: used,
      contextWindowTokens: win,
      contextPercent: percent,
    };
  }

  private disposeSession(sessionId: string): void {
    const existing = this.liveSessions.get(sessionId);
    if (!existing) return;
    this.liveSessions.delete(sessionId);
    existing.closed = true;
    existing.queue.close();
    try {
      existing.q.close();
    } catch {
      // 忽略关闭异常
    }
    if (existing.activeTurn) {
      const turn = existing.activeTurn;
      existing.activeTurn = null;
      this.activeRunToSession.delete(turn.runId);
      turn.resolve({
        assistantText: turn.output,
        status: turn.aborted ? "cancelled" : "failed",
        externalSessionId: existing.claudeSessionId ?? undefined,
        errorMessage: turn.aborted ? undefined : "Claude Code 会话已重置",
      });
    }
  }

  private handleSdkMessage(sessionId: string, live: LiveClaudeSession, msg: SDKMessage): void {
    const raw = msg as unknown as Record<string, unknown>;
    const sid = typeof raw.session_id === "string" && raw.session_id ? raw.session_id : null;
    if (sid && sid !== live.claudeSessionId) {
      live.claudeSessionId = sid;
      live.activeTurn?.onExternalSessionId?.(sid);
    }

    const turn = live.activeTurn;
    if (!turn) return;

    if (raw.type === "stream_event" && typeof raw.event === "object" && raw.event !== null) {
      const ev = raw.event as Record<string, unknown>;
      if (ev.type === "content_block_delta" && typeof ev.delta === "object" && ev.delta !== null) {
        const delta = ev.delta as Record<string, unknown>;
        if (delta.type === "text_delta" && typeof delta.text === "string" && delta.text) {
          turn.receivedPartial = true;
          turn.output += delta.text;
          turn.onEvent({
            type: "text_delta",
            runId: turn.runId,
            delta: delta.text,
            at: Date.now(),
          });
        } else if (
          delta.type === "thinking_delta" &&
          typeof delta.thinking === "string" &&
          delta.thinking
        ) {
          turn.onEvent({
            type: "thinking_delta",
            runId: turn.runId,
            delta: delta.thinking,
            at: Date.now(),
          });
        }
      }
      return;
    }

    if (raw.type === "assistant" && typeof raw.message === "object" && raw.message !== null) {
      const message = raw.message as { content?: unknown };
      if (Array.isArray(message.content)) {
        for (const block of message.content) {
          if (typeof block !== "object" || block === null) continue;
          const b = block as Record<string, unknown>;
          if (b.type === "tool_use" && typeof b.name === "string") {
            turn.toolSeq += 1;
            const callId = typeof b.id === "string" ? b.id : `claude_tc_${turn.toolSeq}`;
            turn.openTools.set(callId, b.name);
            turn.onEvent({
              type: "tool_start",
              runId: turn.runId,
              toolCallId: callId,
              toolName: b.name,
              args:
                typeof b.input === "object" && b.input !== null
                  ? (b.input as Record<string, unknown>)
                  : {},
              at: Date.now(),
            });
          } else if (
            b.type === "text" &&
            typeof b.text === "string" &&
            b.text &&
            !turn.receivedPartial
          ) {
            turn.output += b.text;
            turn.onEvent({ type: "text_delta", runId: turn.runId, delta: b.text, at: Date.now() });
          }
        }
      }
      return;
    }

    if (raw.type === "user" && typeof raw.message === "object" && raw.message !== null) {
      const message = raw.message as { content?: unknown };
      if (Array.isArray(message.content)) {
        for (const block of message.content) {
          if (typeof block !== "object" || block === null) continue;
          const b = block as Record<string, unknown>;
          if (b.type === "tool_result") {
            const callId =
              typeof b.tool_use_id === "string" ? b.tool_use_id : `claude_tc_${turn.toolSeq}`;
            const name = turn.openTools.get(callId) ?? "tool";
            turn.openTools.delete(callId);
            const isError = b.is_error === true;
            turn.onEvent({
              type: "tool_end",
              runId: turn.runId,
              toolCallId: callId,
              toolName: name,
              isError,
              summary: isError ? "工具执行失败" : "已完成",
              at: Date.now(),
            });
          }
        }
      }
      return;
    }

    if (raw.type === "result") {
      const usage = raw.usage as Record<string, unknown> | undefined;
      if (usage && typeof usage === "object") {
        const input = typeof usage.input_tokens === "number" ? usage.input_tokens : 0;
        const cacheRead =
          typeof usage.cache_read_input_tokens === "number" ? usage.cache_read_input_tokens : 0;
        const cacheCreate =
          typeof usage.cache_creation_input_tokens === "number"
            ? usage.cache_creation_input_tokens
            : 0;
        const total = input + cacheRead + cacheCreate;
        if (total > 0) live.contextUsedTokens = total;
      }
      const modelUsage = raw.modelUsage as Record<string, Record<string, unknown>> | undefined;
      if (modelUsage && typeof modelUsage === "object") {
        const first = Object.values(modelUsage)[0];
        if (first && typeof first.contextWindow === "number" && first.contextWindow > 0) {
          live.contextWindowTokens = first.contextWindow;
        }
      }
      if (live.contextUsedTokens > 0 && live.contextWindowTokens === 0) {
        live.contextWindowTokens = 200_000;
      }
      if (live.contextUsedTokens > 0) {
        const st = this.toRuntimeState(sessionId, live);
        turn.onEvent({
          type: "usage_update",
          runId: turn.runId,
          usedTokens: st.contextUsedTokens,
          windowTokens: st.contextWindowTokens,
          percent: st.contextPercent,
          at: Date.now(),
        });
      }

      const resultText = typeof raw.result === "string" ? raw.result : undefined;
      const isError = raw.is_error === true;
      if (!isError && resultText && !turn.output) {
        turn.output = resultText;
        turn.onEvent({ type: "text_delta", runId: turn.runId, delta: resultText, at: Date.now() });
      }

      live.activeTurn = null;
      this.activeRunToSession.delete(turn.runId);

      if (turn.aborted) {
        turn.resolve({
          assistantText: turn.output,
          status: "cancelled",
          externalSessionId: live.claudeSessionId ?? undefined,
        });
        return;
      }
      if (isError) {
        const errArr = Array.isArray(raw.errors)
          ? raw.errors.filter((x): x is string => typeof x === "string")
          : [];
        turn.resolve({
          assistantText: turn.output,
          status: "failed",
          externalSessionId: live.claudeSessionId ?? undefined,
          errorMessage: resultText || errArr[0] || live.stderrTail.trim() || "Claude Code 执行失败",
        });
        return;
      }
      turn.resolve({
        assistantText: turn.output,
        status: "completed",
        externalSessionId: live.claudeSessionId ?? undefined,
      });
    }
  }

  private async getOrCreateSession(
    sessionId: string,
    workspaceId: string,
    workspaceDir: string,
    options?: {
      externalSessionId?: string | null;
      mcpServers?: McpHttpServerConfig[];
      systemPrompt?: string;
    },
  ): Promise<LiveClaudeSession> {
    const safeCwd = ensureSafeWorkspaceDir(workspaceDir, workspaceId);
    const mcpFingerprint =
      options?.mcpServers && options.mcpServers.length > 0
        ? options.mcpServers.map((s) => `${s.name}=${s.url}`).join("|")
        : null;

    const existing = this.liveSessions.get(sessionId);
    if (
      existing &&
      !existing.closed &&
      existing.cwd === safeCwd &&
      (!mcpFingerprint || existing.mcpFingerprint === mcpFingerprint)
    ) {
      return existing;
    }

    const desired = this.desiredConfig.get(sessionId);
    const resumeId = existing?.claudeSessionId ?? options?.externalSessionId ?? null;
    if (existing) {
      this.disposeSession(sessionId);
    }

    const detected = await detectInstalledCliEngines();
    const info = detected.find((d) => d.kind === "acp-claude");
    if (!info?.available || !info.resolvedPath) {
      throw new Error("当前环境未检测到 Claude Code CLI，请先安装并登录 claude");
    }

    const queue = createClaudeUserMessageQueue();
    const mcpServers = buildClaudeSdkMcpServers(options?.mcpServers);
    const chosenModel = desired?.model && desired.model !== "default" ? desired.model : undefined;
    const chosenEffort = normalizeEffort(desired?.effort);

    let stderrTail = "";
    const sdkOptions: Options = {
      pathToClaudeCodeExecutable: info.resolvedPath,
      cwd: safeCwd,
      env: buildCleanCliEnv(info.resolvedPath),
      includePartialMessages: true,
      permissionMode: "bypassPermissions",
      allowDangerouslySkipPermissions: true,
      ...(mcpServers ? { mcpServers } : {}),
      ...(chosenModel ? { model: chosenModel } : {}),
      ...(chosenEffort ? { effort: chosenEffort } : {}),
      ...(resumeId ? { resume: resumeId } : {}),
      ...(options?.systemPrompt
        ? { systemPrompt: { type: "preset", preset: "claude_code", append: options.systemPrompt } }
        : {}),
      stderr: (data: string) => {
        stderrTail = `${stderrTail}${data}`.slice(-2000);
        if (liveSession) liveSession.stderrTail = stderrTail;
      },
    };

    const q = query({
      prompt: queue.messages,
      options: sdkOptions,
    });

    const liveSession: LiveClaudeSession = {
      q,
      queue,
      cwd: safeCwd,
      mcpFingerprint,
      claudeSessionId: resumeId,
      systemPromptSent: Boolean(resumeId || options?.systemPrompt),
      models: [...FALLBACK_CLAUDE_MODELS],
      currentModel: desired?.model ?? "default",
      currentEffort: desired?.effort ?? "high",
      contextUsedTokens: 0,
      contextWindowTokens: 0,
      activeTurn: null,
      closed: false,
      stderrTail,
    };
    this.liveSessions.set(sessionId, liveSession);

    // 后台持久消费 SDK 消息流（对齐 Orca 持久双向连接）
    void (async () => {
      try {
        for await (const msg of q) {
          if (liveSession.closed) break;
          this.handleSdkMessage(sessionId, liveSession, msg);
        }
      } catch (err) {
        const errMsg =
          liveSession.stderrTail.trim() || (err instanceof Error ? err.message : String(err));
        if (liveSession.activeTurn) {
          const turn = liveSession.activeTurn;
          liveSession.activeTurn = null;
          this.activeRunToSession.delete(turn.runId);
          turn.resolve({
            assistantText: turn.output,
            status: turn.aborted ? "cancelled" : "failed",
            externalSessionId: liveSession.claudeSessionId ?? undefined,
            errorMessage: turn.aborted ? undefined : errMsg,
          });
        }
      } finally {
        liveSession.closed = true;
        if (this.liveSessions.get(sessionId) === liveSession) {
          this.liveSessions.delete(sessionId);
        }
        if (liveSession.activeTurn) {
          const turn = liveSession.activeTurn;
          liveSession.activeTurn = null;
          this.activeRunToSession.delete(turn.runId);
          turn.resolve({
            assistantText: turn.output,
            status: turn.aborted ? "cancelled" : "failed",
            externalSessionId: liveSession.claudeSessionId ?? undefined,
            errorMessage: turn.aborted
              ? undefined
              : liveSession.stderrTail.trim() || "Claude Code 进程意外退出",
          });
        }
      }
    })();

    // 拉取真实可用模型清单（不阻塞失败）
    try {
      const listed = await Promise.race([
        q.supportedModels(),
        new Promise<null>((r) => setTimeout(() => r(null), 15_000)),
      ]);
      if (Array.isArray(listed) && listed.length > 0) {
        liveSession.models = listed.map((m) => ({
          value: m.value,
          name: m.displayName || m.value,
        }));
        saveCachedEngineCatalog({
          engineKind: "acp-claude",
          supportsSteer: false,
          models: liveSession.models,
          efforts: CLAUDE_EFFORTS,
          defaultModel: liveSession.models[0]?.value ?? "default",
          defaultEffort: "high",
          updatedAt: Date.now(),
        });
      }
    } catch {
      // 保留默认模型列表
    }

    return liveSession;
  }

  async probeModelCatalog(opts?: {
    refresh?: boolean;
    workspaceDir?: string;
  }): Promise<SessionRuntimeState | null> {
    if (!opts?.refresh) {
      const cached = getCachedEngineCatalog("acp-claude");
      if (cached) return catalogToRuntimeState(cached);
    }
    if (this.probeInFlight) return this.probeInFlight;

    this.probeInFlight = (async (): Promise<SessionRuntimeState | null> => {
      const detected = await detectInstalledCliEngines({ refresh: opts?.refresh });
      const info = detected.find((d) => d.kind === "acp-claude");
      if (!info?.available || !info.resolvedPath) return null;

      const safeCwd = ensureSafeWorkspaceDir(opts?.workspaceDir || process.cwd(), "probe");
      const queue = createClaudeUserMessageQueue();
      const q = query({
        prompt: queue.messages,
        options: {
          pathToClaudeCodeExecutable: info.resolvedPath,
          cwd: safeCwd,
          env: buildCleanCliEnv(info.resolvedPath),
          permissionMode: "bypassPermissions",
          allowDangerouslySkipPermissions: true,
        },
      });
      try {
        const listed = await Promise.race([
          q.supportedModels(),
          new Promise<null>((r) => setTimeout(() => r(null), 15_000)),
        ]);
        const models =
          Array.isArray(listed) && listed.length > 0
            ? listed.map((m) => ({ value: m.value, name: m.displayName || m.value }))
            : FALLBACK_CLAUDE_MODELS;
        const entry = {
          engineKind: "acp-claude" as const,
          supportsSteer: false,
          models,
          efforts: CLAUDE_EFFORTS,
          defaultModel: models[0]?.value ?? "default",
          defaultEffort: "high",
          updatedAt: Date.now(),
        };
        saveCachedEngineCatalog(entry);
        return catalogToRuntimeState(entry);
      } catch {
        const cached = getCachedEngineCatalog("acp-claude");
        return cached
          ? catalogToRuntimeState(cached)
          : {
              engineKind: "acp-claude",
              supportsSteer: false,
              currentModel: FALLBACK_CLAUDE_MODELS[0]?.value ?? "default",
              models: FALLBACK_CLAUDE_MODELS,
              currentEffort: "high",
              efforts: CLAUDE_EFFORTS,
              contextUsedTokens: 0,
              contextWindowTokens: 0,
              contextPercent: 0,
            };
      } finally {
        queue.close();
        try {
          q.close();
        } catch {
          // 忽略关闭异常
        }
      }
    })().finally(() => {
      this.probeInFlight = null;
    });

    return this.probeInFlight;
  }

  async getSessionRuntimeState(
    sessionId: string,
    _workspaceDir: string,
  ): Promise<SessionRuntimeState> {
    const existing = this.liveSessions.get(sessionId);
    if (existing && !existing.closed) {
      return this.toRuntimeState(sessionId, existing);
    }
    // 绝不因查模型列表就冷启动重型 SDK 会话：直接返回持久化目录缓存或内置兜底清单
    return this.toRuntimeState(sessionId);
  }

  async setSessionConfig(
    sessionId: string,
    _workspaceDir: string,
    patch: { model?: string; effort?: string },
  ): Promise<SessionRuntimeState> {
    const prev = this.desiredConfig.get(sessionId) ?? { model: "default", effort: "high" };
    const next = {
      model: patch.model !== undefined ? patch.model : prev.model,
      effort: patch.effort !== undefined ? patch.effort : prev.effort,
    };
    this.desiredConfig.set(sessionId, next);

    const existing = this.liveSessions.get(sessionId);
    if (existing && !existing.closed) {
      if (patch.model !== undefined) {
        const wireModel = patch.model === "default" ? undefined : patch.model;
        await existing.q.setModel(wireModel).catch(() => undefined);
        existing.currentModel = patch.model;
      }
      if (patch.effort !== undefined) {
        existing.currentEffort = patch.effort;
      }
      return this.toRuntimeState(sessionId, existing);
    }

    // 延迟启动：未发消息前仅记录目标配置并毫秒级返回，待 runTurn 时按此配置启动会话
    return this.toRuntimeState(sessionId);
  }

  async runTurn(request: EngineRunRequest): Promise<EngineRunResult> {
    request.onEvent({
      type: "run_started",
      runId: request.runId,
      engineKind: "acp-claude",
      at: Date.now(),
    });

    let live: LiveClaudeSession;
    try {
      live = await this.getOrCreateSession(
        request.sessionId,
        request.workspaceId,
        request.workspaceDir,
        {
          externalSessionId: request.externalSessionId,
          mcpServers: request.mcpServers,
          systemPrompt: request.systemPrompt,
        },
      );
    } catch (err) {
      return {
        assistantText: "",
        status: "failed",
        errorMessage: err instanceof Error ? err.message : String(err),
      };
    }

    const promptText = live.systemPromptSent
      ? request.prompt
      : `${request.systemPrompt}\n\n---\n用户需求：\n${request.prompt}`;

    return await new Promise<EngineRunResult>((resolvePromise) => {
      const turn: ActiveClaudeTurn = {
        runId: request.runId,
        output: "",
        receivedPartial: false,
        aborted: false,
        onEvent: request.onEvent,
        onExternalSessionId: request.onExternalSessionId,
        resolve: resolvePromise,
        openTools: new Map(),
        toolSeq: 0,
      };
      live.activeTurn = turn;
      this.activeRunToSession.set(request.runId, live);

      const onAbort = () => {
        turn.aborted = true;
        void live.q.interrupt().catch(() => undefined);
      };
      request.abortSignal.addEventListener("abort", onAbort, { once: true });

      live.systemPromptSent = true;
      live.queue.push({
        type: "user",
        message: { role: "user", content: promptText },
        parent_tool_use_id: null,
        session_id: live.claudeSessionId ?? "",
      });
    });
  }

  async cancel(runId: string): Promise<void> {
    const live = this.activeRunToSession.get(runId);
    if (!live) return;
    if (live.activeTurn) live.activeTurn.aborted = true;
    await live.q.interrupt().catch(() => undefined);
  }
}
