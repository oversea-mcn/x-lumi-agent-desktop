import { type ChildProcess, spawn } from "node:child_process";
import type {
  EngineRunRequest,
  EngineRunResult,
  LumiAgentEngine,
  McpHttpServerConfig,
} from "@lumi-desktop/engine-core";
import type { RuntimeOptionChoice, SessionRuntimeState } from "@lumi-desktop/shared";
import { AcpJsonRpcPeer } from "./acp-peer.ts";
import { detectInstalledCliEngines } from "./detect.ts";
import { buildCleanCliEnv, ensureSafeWorkspaceDir, normalizeMcpServerKey } from "./env-utils.ts";
import {
  type CachedEngineCatalog,
  catalogToRuntimeState,
  getCachedEngineCatalog,
  saveCachedEngineCatalog,
} from "./model-catalog.ts";

interface CodexModelCatalogEntry {
  id: string;
  displayName: string;
  defaultEffort: string | null;
  efforts: RuntimeOptionChoice[];
}

interface ActiveCodexTurn {
  runId: string;
  turnId: string | null;
  output: string;
  onEvent: EngineRunRequest["onEvent"];
  resolve: (result: EngineRunResult) => void;
  toolNames: Map<string, string>;
  toolSeq: number;
  aborted: boolean;
}

interface LiveCodexSession {
  proc: ChildProcess;
  peer: AcpJsonRpcPeer;
  threadId: string;
  cwd: string;
  mcpFingerprint: string | null;
  systemPromptSent: boolean;
  catalog: CodexModelCatalogEntry[];
  currentModel: string | null;
  currentEffort: string | null;
  contextUsedTokens: number;
  contextWindowTokens: number;
  activeTurn: ActiveCodexTurn | null;
}

const EFFORT_LABELS: Record<string, string> = {
  minimal: "Min",
  low: "Low",
  medium: "Med",
  high: "High",
  xhigh: "Extra",
};

/** 解析 Codex `app-server` `model/list` 返回的模型与 Reasoning Effort 清单。 */
export function parseCodexModelList(raw: unknown): CodexModelCatalogEntry[] {
  const data =
    typeof raw === "object" && raw !== null && Array.isArray((raw as { data?: unknown }).data)
      ? ((raw as { data: unknown[] }).data as Array<Record<string, unknown>>)
      : [];
  const entries: CodexModelCatalogEntry[] = [];
  for (const item of data) {
    if (!item || typeof item !== "object" || item.hidden === true) continue;
    const id =
      typeof item.model === "string" && item.model
        ? item.model
        : typeof item.id === "string"
          ? item.id
          : "";
    if (!id) continue;
    const displayName =
      typeof item.displayName === "string" && item.displayName ? item.displayName : id;
    const rawEfforts = Array.isArray(item.supportedReasoningEfforts)
      ? (item.supportedReasoningEfforts as Array<Record<string, unknown>>)
      : [];
    const efforts: RuntimeOptionChoice[] = [];
    for (const eff of rawEfforts) {
      const val = typeof eff.reasoningEffort === "string" ? eff.reasoningEffort : "";
      if (!val) continue;
      efforts.push({ value: val, name: EFFORT_LABELS[val] ?? val });
    }
    const defaultEffort =
      typeof item.defaultReasoningEffort === "string"
        ? item.defaultReasoningEffort
        : (efforts.find((e) => e.value === "medium")?.value ?? efforts[0]?.value ?? null);
    entries.push({ id, displayName, defaultEffort, efforts });
  }
  return entries;
}

/** 构造传递给 Codex `thread/start` / `thread/resume` 的 `config.mcp_servers` 对象（零命令行转义风险）。 */
export function buildCodexMcpConfig(
  mcpServers?: McpHttpServerConfig[],
): Record<string, { url: string; http_headers: Record<string, string> }> | undefined {
  if (!mcpServers || mcpServers.length === 0) return undefined;
  const map: Record<string, { url: string; http_headers: Record<string, string> }> = {};
  for (const srv of mcpServers) {
    const key = normalizeMcpServerKey(srv.name);
    map[key] = {
      url: srv.url,
      http_headers: { "x-lumi-mcp-token": srv.authToken },
    };
  }
  return map;
}

function readCodexItemLabel(item: Record<string, unknown>): string {
  const itemType = typeof item.type === "string" ? item.type : "tool";
  if (itemType === "commandExecution" || itemType === "command_execution") {
    const cmd = typeof item.command === "string" ? item.command : "";
    return cmd ? cmd.slice(0, 80) : "执行命令";
  }
  if (itemType === "mcpToolCall" || itemType === "mcp_tool_call") {
    const tool = typeof item.tool === "string" ? item.tool : "";
    const server = typeof item.server === "string" ? item.server : "";
    return server && tool ? `${server}:${tool}` : tool || "MCP 工具";
  }
  if (itemType === "fileChange" || itemType === "file_change") return "修改文件";
  if (itemType === "webSearch" || itemType === "web_search") return "联网检索";
  return itemType;
}

function isCodexToolItemType(itemType: string): boolean {
  return (
    itemType === "commandExecution" ||
    itemType === "command_execution" ||
    itemType === "mcpToolCall" ||
    itemType === "mcp_tool_call" ||
    itemType === "fileChange" ||
    itemType === "file_change" ||
    itemType === "webSearch" ||
    itemType === "web_search"
  );
}

/**
 * Orca 同款 Codex 底层引擎：基于长驻 `codex app-server`（JSON-RPC 2.0 over stdio）。
 * - 每会话复用常驻 `codex app-server` 进程与 thread，不再每轮冷启 `codex exec`；
 * - 实时读取 `model/list` 获取账号真实可用模型与 Reasoning Effort；
 * - 通过 `thread/start` / `thread/resume` 的 `config.mcp_servers` 注入本地与云端 MCP；
 * - 原生支持 `turn/start`、`turn/steer`（运行中插话）、`turn/interrupt`（即时中止不杀服务）、
 *   `thread/tokenUsage/updated`（实时上下文窗口占比）与全自动审批响应。
 */
export class CodexAppServerEngine implements LumiAgentEngine {
  readonly kind = "acp-codex" as const;
  private readonly liveSessions = new Map<string, LiveCodexSession>();
  private readonly activeRunToSession = new Map<string, LiveCodexSession>();
  private readonly desiredConfig = new Map<
    string,
    { model: string | null; effort: string | null }
  >();
  private probeInFlight: Promise<SessionRuntimeState | null> | null = null;

  private saveCatalog(catalog: CodexModelCatalogEntry[]): CachedEngineCatalog | null {
    if (catalog.length === 0) return null;
    const models: RuntimeOptionChoice[] = catalog.map((m) => ({
      value: m.id,
      name: m.displayName,
    }));
    const effortsByModel: CachedEngineCatalog["effortsByModel"] = {};
    for (const m of catalog) {
      effortsByModel[m.id] = {
        efforts: m.efforts,
        defaultEffort: m.defaultEffort,
      };
    }
    const first = catalog[0];
    const entry: CachedEngineCatalog = {
      engineKind: "acp-codex",
      supportsSteer: true,
      models,
      efforts: first?.efforts ?? [
        { value: "low", name: "Low" },
        { value: "medium", name: "Med" },
        { value: "high", name: "High" },
        { value: "xhigh", name: "Extra" },
      ],
      defaultModel: first?.id ?? null,
      defaultEffort: first?.defaultEffort ?? "medium",
      effortsByModel,
      updatedAt: Date.now(),
    };
    saveCachedEngineCatalog(entry);
    return entry;
  }

  private toRuntimeState(live: LiveCodexSession | undefined): SessionRuntimeState {
    const models: RuntimeOptionChoice[] = (live?.catalog ?? []).map((m) => ({
      value: m.id,
      name: m.displayName,
    }));
    const activeEntry =
      live?.catalog.find((m) => m.id === live.currentModel) ?? live?.catalog[0] ?? null;
    const efforts = activeEntry?.efforts ?? [
      { value: "low", name: "Low" },
      { value: "medium", name: "Med" },
      { value: "high", name: "High" },
      { value: "xhigh", name: "Extra" },
    ];
    const used = live?.contextUsedTokens ?? 0;
    const win = live?.contextWindowTokens ?? 0;
    const percent = win > 0 ? Math.min(100, Math.round((used / win) * 100)) : 0;

    return {
      engineKind: "acp-codex",
      supportsSteer: true,
      currentModel: live?.currentModel ?? models[0]?.value ?? null,
      models,
      currentEffort: live?.currentEffort ?? activeEntry?.defaultEffort ?? "medium",
      efforts,
      contextUsedTokens: used,
      contextWindowTokens: win,
      contextPercent: percent,
    };
  }

  private disposeSession(sessionId: string): void {
    const existing = this.liveSessions.get(sessionId);
    if (!existing) return;
    this.liveSessions.delete(sessionId);
    if (existing.activeTurn) {
      const turn = existing.activeTurn;
      existing.activeTurn = null;
      this.activeRunToSession.delete(turn.runId);
      turn.resolve({
        assistantText: turn.output,
        status: turn.aborted ? "cancelled" : "failed",
        externalSessionId: existing.threadId,
        errorMessage: turn.aborted ? undefined : "Codex 后台会话已重置",
      });
    }
    existing.peer.close();
    existing.proc.kill("SIGTERM");
  }

  private handleNotification(live: LiveCodexSession, method: string, params: unknown): void {
    const p = (typeof params === "object" && params !== null ? params : {}) as Record<
      string,
      unknown
    >;
    const turn = live.activeTurn;

    if (method === "thread/tokenUsage/updated") {
      const usage = p.tokenUsage as Record<string, unknown> | undefined;
      const last = (usage?.last ?? usage?.total) as Record<string, unknown> | undefined;
      const totalTokens =
        typeof last?.totalTokens === "number"
          ? last.totalTokens
          : typeof last?.inputTokens === "number"
            ? last.inputTokens
            : undefined;
      const contextWindow =
        typeof usage?.modelContextWindow === "number" && usage.modelContextWindow > 0
          ? usage.modelContextWindow
          : 258_000;
      if (totalTokens !== undefined && totalTokens >= 0) {
        live.contextUsedTokens = totalTokens;
        live.contextWindowTokens = contextWindow;
        if (turn) {
          const st = this.toRuntimeState(live);
          turn.onEvent({
            type: "usage_update",
            runId: turn.runId,
            usedTokens: st.contextUsedTokens,
            windowTokens: st.contextWindowTokens,
            percent: st.contextPercent,
            at: Date.now(),
          });
        }
      }
      return;
    }

    if (!turn) return;

    if (method === "turn/started") {
      const turnObj = p.turn as { id?: unknown } | undefined;
      const tid =
        typeof turnObj?.id === "string"
          ? turnObj.id
          : typeof p.turnId === "string"
            ? p.turnId
            : null;
      if (tid) turn.turnId = tid;
      return;
    }

    if (method === "item/agentMessage/delta") {
      const delta = typeof p.delta === "string" ? p.delta : "";
      if (delta) {
        turn.output += delta;
        turn.onEvent({ type: "text_delta", runId: turn.runId, delta, at: Date.now() });
      }
      return;
    }

    if (method === "item/reasoning/summaryTextDelta" || method === "item/reasoning/textDelta") {
      const delta = typeof p.delta === "string" ? p.delta : "";
      if (delta) {
        turn.onEvent({ type: "thinking_delta", runId: turn.runId, delta, at: Date.now() });
      }
      return;
    }

    if (method === "item/started" && typeof p.item === "object" && p.item !== null) {
      const item = p.item as Record<string, unknown>;
      const itemType = typeof item.type === "string" ? item.type : "";
      if (isCodexToolItemType(itemType)) {
        turn.toolSeq += 1;
        const callId = typeof item.id === "string" ? item.id : `codex_tc_${turn.toolSeq}`;
        const label = readCodexItemLabel(item);
        turn.toolNames.set(callId, label);
        turn.onEvent({
          type: "tool_start",
          runId: turn.runId,
          toolCallId: callId,
          toolName: label,
          args: {},
          at: Date.now(),
        });
      }
      return;
    }

    if (method === "item/completed" && typeof p.item === "object" && p.item !== null) {
      const item = p.item as Record<string, unknown>;
      const itemType = typeof item.type === "string" ? item.type : "";
      if ((itemType === "agentMessage" || itemType === "agent_message") && !turn.output) {
        const text = typeof item.text === "string" ? item.text : "";
        if (text) {
          turn.output = text;
          turn.onEvent({ type: "text_delta", runId: turn.runId, delta: text, at: Date.now() });
        }
        return;
      }
      if (isCodexToolItemType(itemType)) {
        const callId = typeof item.id === "string" ? item.id : `codex_tc_${turn.toolSeq}`;
        const label = turn.toolNames.get(callId) ?? readCodexItemLabel(item);
        turn.toolNames.delete(callId);
        const exitCode = typeof item.exitCode === "number" ? item.exitCode : 0;
        const failed = item.status === "failed" || exitCode !== 0;
        turn.onEvent({
          type: "tool_end",
          runId: turn.runId,
          toolCallId: callId,
          toolName: label,
          isError: failed,
          summary: failed ? `失败（退出码 ${exitCode}）` : "已完成",
          at: Date.now(),
        });
      }
      return;
    }

    if (method === "turn/completed") {
      const turnObj = p.turn as { status?: unknown; error?: { message?: unknown } } | undefined;
      const rawStatus = typeof turnObj?.status === "string" ? turnObj.status : "completed";
      const errMsg =
        typeof turnObj?.error?.message === "string" ? turnObj.error.message : undefined;
      live.activeTurn = null;
      this.activeRunToSession.delete(turn.runId);

      if (turn.aborted || rawStatus === "interrupted" || rawStatus === "cancelled") {
        turn.resolve({
          assistantText: turn.output,
          status: "cancelled",
          externalSessionId: live.threadId,
        });
        return;
      }
      if (rawStatus === "failed" || errMsg) {
        turn.resolve({
          assistantText: turn.output,
          status: "failed",
          externalSessionId: live.threadId,
          errorMessage: errMsg ?? "Codex 回合执行失败",
        });
        return;
      }
      turn.resolve({
        assistantText: turn.output,
        status: "completed",
        externalSessionId: live.threadId,
      });
      return;
    }

    if (method === "error") {
      const errObj = p.error as { message?: unknown } | undefined;
      const msg =
        (typeof errObj?.message === "string" && errObj.message) ||
        (typeof p.message === "string" && p.message) ||
        "Codex 服务报错";
      const willRetry = p.willRetry === true;
      if (!willRetry) {
        live.activeTurn = null;
        this.activeRunToSession.delete(turn.runId);
        turn.resolve({
          assistantText: turn.output,
          status: "failed",
          externalSessionId: live.threadId,
          errorMessage: msg,
        });
      }
    }
  }

  private async getOrCreateSession(
    sessionId: string,
    workspaceId: string,
    workspaceDir: string,
    options?: {
      externalSessionId?: string | null;
      mcpServers?: McpHttpServerConfig[];
      onExternalSessionId?: (id: string) => void;
    },
  ): Promise<LiveCodexSession> {
    const safeCwd = ensureSafeWorkspaceDir(workspaceDir, workspaceId);
    const mcpFingerprint =
      options?.mcpServers && options.mcpServers.length > 0
        ? options.mcpServers.map((s) => `${s.name}=${s.url}`).join("|")
        : null;

    const existing = this.liveSessions.get(sessionId);
    if (
      existing &&
      !existing.peer.closed &&
      existing.cwd === safeCwd &&
      (!mcpFingerprint || existing.mcpFingerprint === mcpFingerprint)
    ) {
      return existing;
    }

    const prevModel = existing?.currentModel ?? null;
    const prevEffort = existing?.currentEffort ?? null;
    const resumeThreadId = existing?.threadId ?? options?.externalSessionId ?? null;
    if (existing) {
      this.disposeSession(sessionId);
    }

    const detected = await detectInstalledCliEngines();
    const info = detected.find((d) => d.kind === "acp-codex");
    if (!info?.available || !info.resolvedPath) {
      throw new Error("当前环境未检测到 Codex CLI，请先安装并登录 codex");
    }

    const isWinCmd = process.platform === "win32" && /\.(cmd|bat)$/i.test(info.resolvedPath);
    const proc = spawn(info.resolvedPath, ["app-server"], {
      cwd: safeCwd,
      stdio: ["pipe", "pipe", "pipe"],
      shell: isWinCmd,
      windowsHide: true,
      env: buildCleanCliEnv(info.resolvedPath),
    });

    if (!proc.stdout || !proc.stdin) {
      proc.kill();
      throw new Error("无法建立 Codex app-server stdio 通道");
    }

    let stderrTail = "";
    proc.stderr?.on("data", (chunk: Buffer) => {
      stderrTail = `${stderrTail}${chunk.toString("utf8")}`.slice(-2000);
    });

    let liveRef: LiveCodexSession | null = null;
    const peer = new AcpJsonRpcPeer(proc.stdout, proc.stdin, {
      onNotification: (method, params) => {
        if (liveRef) this.handleNotification(liveRef, method, params);
      },
      onRequest: (method) => {
        // 对齐 Orca Full-Access 策略：自动批准命令/文件修改审批，防止回合死锁
        if (
          method === "item/commandExecution/requestApproval" ||
          method === "item/fileChange/requestApproval"
        ) {
          return { decision: "accept" };
        }
        if (method === "mcpServer/elicitation/request") {
          return { action: "decline" };
        }
        return {};
      },
      onClose: (err) => {
        if (this.liveSessions.get(sessionId)?.peer === peer) {
          this.liveSessions.delete(sessionId);
        }
        if (liveRef?.activeTurn) {
          const turn = liveRef.activeTurn;
          liveRef.activeTurn = null;
          this.activeRunToSession.delete(turn.runId);
          turn.resolve({
            assistantText: turn.output,
            status: turn.aborted ? "cancelled" : "failed",
            externalSessionId: liveRef.threadId,
            errorMessage: turn.aborted ? undefined : stderrTail.trim() || err.message,
          });
        }
      },
    });

    proc.on("exit", () => {
      peer.close(new Error(stderrTail.trim() || "Codex app-server 进程已退出"));
    });

    try {
      await peer.request(
        "initialize",
        {
          clientInfo: { name: "lumi_desktop", title: "Lumi Desktop", version: "0.1.0" },
          capabilities: { experimentalApi: true },
        },
        45_000,
      );
      await peer.notify("initialized", {});

      const modelsRaw = await peer.request("model/list", {}, 20_000).catch(() => null);
      const catalog = parseCodexModelList(modelsRaw);
      this.saveCatalog(catalog);

      const desired = this.desiredConfig.get(sessionId);

      const mcpConfig = buildCodexMcpConfig(options?.mcpServers);
      const threadParams: Record<string, unknown> = {
        cwd: safeCwd,
        approvalPolicy: "never",
        sandbox: "danger-full-access",
        ...(mcpConfig ? { config: { mcp_servers: mcpConfig } } : {}),
      };

      let threadRes: {
        thread?: { id?: string };
        model?: string;
        reasoningEffort?: string;
      } | null = null;

      if (resumeThreadId) {
        threadRes = await peer
          .request<{ thread?: { id?: string }; model?: string; reasoningEffort?: string }>(
            "thread/resume",
            { ...threadParams, threadId: resumeThreadId },
            45_000,
          )
          .catch(() => null);
      }

      const resumed = Boolean(threadRes?.thread?.id);
      if (!threadRes?.thread?.id) {
        threadRes = await peer.request<{
          thread?: { id?: string };
          model?: string;
          reasoningEffort?: string;
        }>("thread/start", threadParams, 45_000);
      }

      const threadId = threadRes?.thread?.id;
      if (!threadId) {
        throw new Error("Codex app-server 未返回 threadId");
      }

      const session: LiveCodexSession = {
        proc,
        peer,
        threadId,
        cwd: safeCwd,
        mcpFingerprint,
        systemPromptSent: resumed,
        catalog,
        currentModel: desired?.model ?? prevModel ?? threadRes.model ?? catalog[0]?.id ?? null,
        currentEffort:
          desired?.effort ??
          prevEffort ??
          threadRes.reasoningEffort ??
          catalog[0]?.defaultEffort ??
          "medium",
        contextUsedTokens: 0,
        contextWindowTokens: 0,
        activeTurn: null,
      };
      liveRef = session;
      this.liveSessions.set(sessionId, session);
      options?.onExternalSessionId?.(threadId);
      return session;
    } catch (err) {
      peer.close(err instanceof Error ? err : new Error(String(err)));
      proc.kill("SIGTERM");
      throw new Error(stderrTail.trim() || (err instanceof Error ? err.message : String(err)));
    }
  }

  async probeModelCatalog(opts?: {
    refresh?: boolean;
    workspaceDir?: string;
  }): Promise<SessionRuntimeState | null> {
    if (!opts?.refresh) {
      const cached = getCachedEngineCatalog("acp-codex");
      if (cached) return catalogToRuntimeState(cached);
    }
    if (this.probeInFlight) return this.probeInFlight;

    this.probeInFlight = (async (): Promise<SessionRuntimeState | null> => {
      const detected = await detectInstalledCliEngines({ refresh: opts?.refresh });
      const info = detected.find((d) => d.kind === "acp-codex");
      if (!info?.available || !info.resolvedPath) return null;

      const safeCwd = ensureSafeWorkspaceDir(opts?.workspaceDir || process.cwd(), "probe");
      const isWinCmd = process.platform === "win32" && /\.(cmd|bat)$/i.test(info.resolvedPath);
      const proc = spawn(info.resolvedPath, ["app-server"], {
        cwd: safeCwd,
        stdio: ["pipe", "pipe", "pipe"],
        shell: isWinCmd,
        windowsHide: true,
        env: buildCleanCliEnv(info.resolvedPath),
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
            clientInfo: { name: "lumi_desktop", title: "Lumi Desktop", version: "0.1.0" },
            capabilities: { experimentalApi: true },
          },
          20_000,
        );
        await peer.notify("initialized", {});
        const modelsRaw = await peer.request("model/list", {}, 15_000).catch(() => null);
        const catalog = parseCodexModelList(modelsRaw);
        const saved = this.saveCatalog(catalog);
        return saved ? catalogToRuntimeState(saved) : null;
      } catch {
        const cached = getCachedEngineCatalog("acp-codex");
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
    const cached = getCachedEngineCatalog("acp-codex");
    if (cached) {
      return catalogToRuntimeState(cached, desired);
    }
    const probed = await this.probeModelCatalog({ workspaceDir });
    if (probed) {
      const fresh = getCachedEngineCatalog("acp-codex");
      return fresh ? catalogToRuntimeState(fresh, desired) : probed;
    }
    return this.toRuntimeState(undefined);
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
      if (patch.model !== undefined) {
        existing.currentModel = patch.model;
        const entry = existing.catalog.find((m) => m.id === patch.model);
        if (
          entry &&
          existing.currentEffort &&
          entry.efforts.length > 0 &&
          !entry.efforts.some((e) => e.value === existing.currentEffort)
        ) {
          existing.currentEffort = entry.defaultEffort;
        }
      }
      if (patch.effort !== undefined) {
        existing.currentEffort = patch.effort;
      }
      return this.toRuntimeState(existing);
    }

    // 延迟启动：未发消息前不冷启 codex app-server，直接合并目录缓存秒回
    const cached = getCachedEngineCatalog("acp-codex");
    if (cached) {
      return catalogToRuntimeState(cached, next);
    }
    const probed = await this.probeModelCatalog({ workspaceDir });
    const fresh = getCachedEngineCatalog("acp-codex");
    if (fresh) return catalogToRuntimeState(fresh, next);
    return (
      probed ?? {
        ...this.toRuntimeState(undefined),
        currentModel: next.model,
        currentEffort: next.effort ?? "medium",
      }
    );
  }

  async runTurn(request: EngineRunRequest): Promise<EngineRunResult> {
    request.onEvent({
      type: "run_started",
      runId: request.runId,
      engineKind: "acp-codex",
      at: Date.now(),
    });

    let live: LiveCodexSession;
    try {
      live = await this.getOrCreateSession(
        request.sessionId,
        request.workspaceId,
        request.workspaceDir,
        {
          externalSessionId: request.externalSessionId,
          mcpServers: request.mcpServers,
          onExternalSessionId: request.onExternalSessionId,
        },
      );
    } catch (err) {
      return {
        assistantText: "",
        status: "failed",
        errorMessage: err instanceof Error ? err.message : String(err),
      };
    }

    const textToSend = live.systemPromptSent
      ? request.prompt
      : `${request.systemPrompt}\n\n---\n用户需求：\n${request.prompt}`;

    return await new Promise<EngineRunResult>((resolvePromise) => {
      const turnState: ActiveCodexTurn = {
        runId: request.runId,
        turnId: null,
        output: "",
        onEvent: request.onEvent,
        resolve: resolvePromise,
        toolNames: new Map(),
        toolSeq: 0,
        aborted: false,
      };
      live.activeTurn = turnState;
      this.activeRunToSession.set(request.runId, live);

      const onAbort = () => {
        turnState.aborted = true;
        if (turnState.turnId) {
          void live.peer
            .request(
              "turn/interrupt",
              { threadId: live.threadId, turnId: turnState.turnId },
              10_000,
            )
            .catch(() => undefined);
        }
      };
      request.abortSignal.addEventListener("abort", onAbort, { once: true });

      const turnParams: Record<string, unknown> = {
        threadId: live.threadId,
        input: [{ type: "text", text: textToSend }],
        approvalPolicy: "never",
      };
      if (live.currentModel && live.currentModel !== "default") {
        turnParams.model = live.currentModel;
      }
      if (live.currentEffort) {
        turnParams.effort = live.currentEffort;
      }

      void live.peer
        .request<{ turn?: { id?: string } }>("turn/start", turnParams, 60_000)
        .then((res) => {
          live.systemPromptSent = true;
          if (res?.turn?.id && !turnState.turnId) {
            turnState.turnId = res.turn.id;
          }
          if (turnState.aborted && turnState.turnId) {
            void live.peer
              .request(
                "turn/interrupt",
                { threadId: live.threadId, turnId: turnState.turnId },
                10_000,
              )
              .catch(() => undefined);
          }
        })
        .catch((err) => {
          request.abortSignal.removeEventListener("abort", onAbort);
          if (live.activeTurn === turnState) {
            live.activeTurn = null;
            this.activeRunToSession.delete(request.runId);
            resolvePromise({
              assistantText: turnState.output,
              status: turnState.aborted ? "cancelled" : "failed",
              externalSessionId: live.threadId,
              errorMessage: err instanceof Error ? err.message : String(err),
            });
          }
        });
    });
  }

  async steer(runId: string, text: string): Promise<boolean> {
    const live = this.activeRunToSession.get(runId);
    const turn = live?.activeTurn;
    if (!live || !turn || turn.aborted || !turn.turnId) return false;
    try {
      await live.peer.request(
        "turn/steer",
        {
          threadId: live.threadId,
          expectedTurnId: turn.turnId,
          input: [{ type: "text", text }],
        },
        15_000,
      );
      return true;
    } catch {
      return false;
    }
  }

  async cancel(runId: string): Promise<void> {
    const live = this.activeRunToSession.get(runId);
    const turn = live?.activeTurn;
    if (!live || !turn) return;
    turn.aborted = true;
    if (turn.turnId) {
      await live.peer
        .request("turn/interrupt", { threadId: live.threadId, turnId: turn.turnId }, 10_000)
        .catch(() => undefined);
    }
  }
}
