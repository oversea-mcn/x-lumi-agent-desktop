import {
  Agent,
  type AgentEvent,
  type AgentMessage,
  type StreamFn,
} from "@earendil-works/pi-agent-core";
import type { EngineRunRequest, EngineRunResult, LumiAgentEngine } from "@lumi-desktop/engine-core";
import { commentReplyPayloadSchema, publishPayloadSchema } from "@lumi-desktop/shared";
import { pruneOldMediaContext } from "./context-prune.ts";
import {
  createLumiLocalTools,
  PROPOSE_COMMENT_REPLY_TOOL_NAME,
  PROPOSE_PUBLISH_TOOL_NAME,
} from "./lumi-tools.ts";
import { loadPiMcpTools } from "./mcp-bridge.ts";
import { buildPiModel, createMultiWireStreamFn } from "./model-router.ts";

export interface PiEngineOptions {
  /** 测试可注入自定义 streamFn；生产默认使用多协议懒加载流式分发器。 */
  streamFn?: StreamFn;
  keepRecentImageMessages?: number;
}

export class PiLumiEngine implements LumiAgentEngine {
  readonly kind = "pi" as const;
  private readonly activeAgents = new Map<string, Agent>();
  private readonly streamFn: StreamFn;
  private readonly keepRecentImageMessages: number;

  constructor(options: PiEngineOptions = {}) {
    this.streamFn = options.streamFn ?? createMultiWireStreamFn();
    this.keepRecentImageMessages = options.keepRecentImageMessages ?? 2;
  }

  async runTurn(request: EngineRunRequest): Promise<EngineRunResult> {
    const model = buildPiModel(request.model);
    const localTools = createLumiLocalTools({
      workspaceDir: request.workspaceDir,
      extraMountDirs: request.extraMountDirs,
      knowledge: request.knowledge,
      tasks: request.tasks,
    });
    // 同步挂载非重复的 MCP 工具（云端社媒/找对标/生图/广告/自定义 MCP，跳过已由本地原生工具覆盖的 lumi）
    const extraMcpServers = request.mcpServers?.filter((s) => s.name !== "lumi");
    const mcpTools = await loadPiMcpTools(extraMcpServers, new Set(localTools.map((t) => t.name)));
    const tools = [...localTools, ...mcpTools];

    const historyMessages: AgentMessage[] = request.history.map((m) =>
      m.role === "user"
        ? { role: "user", content: m.content, timestamp: m.createdAt }
        : {
            role: "assistant",
            content: [{ type: "text", text: m.content }],
            api: model.api,
            provider: model.provider,
            model: model.id,
            usage: {
              input: 0,
              output: 0,
              cacheRead: 0,
              cacheWrite: 0,
              totalTokens: 0,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
            },
            stopReason: "stop",
            timestamp: m.createdAt,
          },
    );

    let createdApproval = false;
    let assistantText = "";

    const agent = new Agent({
      initialState: {
        systemPrompt: request.systemPrompt,
        model,
        tools,
        messages: historyMessages,
        thinkingLevel: "off",
      },
      streamFn: this.streamFn,
      sessionId: request.sessionId,
      getApiKey: (provider) => {
        if (provider === "ollama") return "ollama-local";
        return request.secrets.getProviderApiKey(provider as typeof request.model.provider);
      },
      transformContext: async (msgs) => pruneOldMediaContext(msgs, this.keepRecentImageMessages),
      beforeToolCall: async ({ toolCall, args }) => {
        if (toolCall.name === PROPOSE_PUBLISH_TOOL_NAME) {
          const parsed = publishPayloadSchema.safeParse(args);
          if (!parsed.success) {
            return {
              block: true,
              reason: `发布签核参数不合法: ${parsed.error.issues.map((i) => i.message).join("; ")}`,
            };
          }
          const targetLabels =
            parsed.data.targets && parsed.data.targets.length > 0
              ? parsed.data.targets.map((t) =>
                  t.handle ? `${t.platform}(${t.handle})` : t.platform,
                )
              : (parsed.data.platforms ?? []);
          const headline =
            parsed.data.title ||
            parsed.data.body
              ?.split(/\r?\n/)
              .find((l) => l.trim())
              ?.slice(0, 40) ||
            parsed.data.caption
              ?.split(/\r?\n/)
              .find((l) => l.trim())
              ?.slice(0, 40) ||
            "发布内容";
          const summary = `发布到 ${targetLabels.join("、")}：${headline}`;
          const created = await request.approvals.createPublishApproval({
            workspaceId: request.workspaceId,
            sessionId: request.sessionId,
            runId: request.runId,
            summary,
            payload: parsed.data,
          });
          createdApproval = true;
          request.onEvent({
            type: "approval_created",
            runId: request.runId,
            approvalId: created.approvalId,
            kind: created.kind,
            summary: created.summary,
            at: Date.now(),
          });
          return {
            block: true,
            reason: `已生成待签核发布卡（${created.approvalId}），正在等待运营人员人工签字，请勿重复提议。`,
            terminate: true,
          };
        }

        if (toolCall.name === PROPOSE_COMMENT_REPLY_TOOL_NAME) {
          if (!request.approvals.createCommentReplyApproval) {
            return { block: true, reason: "当前环境未启用评论回复签核" };
          }
          const parsed = commentReplyPayloadSchema.safeParse(args);
          if (!parsed.success) {
            return {
              block: true,
              reason: `评论回复参数不合法: ${parsed.error.issues.map((i) => i.message).join("; ")}`,
            };
          }
          const summary = `回复 ${parsed.data.platform} 评论（${parsed.data.authorName || parsed.data.commentId}）`;
          const created = await request.approvals.createCommentReplyApproval({
            workspaceId: request.workspaceId,
            sessionId: request.sessionId,
            runId: request.runId,
            summary,
            payload: parsed.data,
          });
          createdApproval = true;
          request.onEvent({
            type: "approval_created",
            runId: request.runId,
            approvalId: created.approvalId,
            kind: created.kind,
            summary: created.summary,
            at: Date.now(),
          });
          return {
            block: true,
            reason: `已生成评论回复待签核卡（${created.approvalId}），请等待人工确认。`,
            terminate: true,
          };
        }

        return undefined;
      },
    });

    this.activeAgents.set(request.runId, agent);
    const onAbort = () => agent.abort();
    request.abortSignal.addEventListener("abort", onAbort, { once: true });

    const unsubscribe = agent.subscribe((ev: AgentEvent) => {
      const now = Date.now();
      switch (ev.type) {
        case "message_update": {
          const inner = ev.assistantMessageEvent;
          if (inner.type === "text_delta" && inner.delta) {
            assistantText += inner.delta;
            request.onEvent({
              type: "text_delta",
              runId: request.runId,
              delta: inner.delta,
              at: now,
            });
          } else if (inner.type === "thinking_delta" && inner.delta) {
            request.onEvent({
              type: "thinking_delta",
              runId: request.runId,
              delta: inner.delta,
              at: now,
            });
          }
          break;
        }
        case "tool_execution_start": {
          request.onEvent({
            type: "tool_start",
            runId: request.runId,
            toolCallId: ev.toolCallId,
            toolName: ev.toolName,
            args:
              typeof ev.args === "object" && ev.args !== null
                ? (ev.args as Record<string, unknown>)
                : {},
            at: now,
          });
          break;
        }
        case "tool_execution_end": {
          const textSummary =
            Array.isArray(ev.result?.content) && ev.result.content[0]?.type === "text"
              ? String(ev.result.content[0].text).slice(0, 300)
              : "";
          request.onEvent({
            type: "tool_end",
            runId: request.runId,
            toolCallId: ev.toolCallId,
            toolName: ev.toolName,
            isError: ev.isError,
            summary: textSummary,
            at: now,
          });
          break;
        }
        default:
          break;
      }
    });

    request.onEvent({
      type: "run_started",
      runId: request.runId,
      engineKind: this.kind,
      at: Date.now(),
    });

    try {
      await agent.prompt(request.prompt);
      await agent.waitForIdle();

      if (request.abortSignal.aborted) {
        return { assistantText, status: "cancelled" };
      }
      if (agent.state.errorMessage) {
        return {
          assistantText,
          status: "failed",
          errorMessage: agent.state.errorMessage,
        };
      }
      if (createdApproval) {
        const finalText = assistantText.trim() || "已生成发布签核卡，请核对内容后点击签字发布。";
        return { assistantText: finalText, status: "waiting_approval" };
      }
      return { assistantText, status: "completed" };
    } catch (err) {
      return {
        assistantText,
        status: request.abortSignal.aborted ? "cancelled" : "failed",
        errorMessage: err instanceof Error ? err.message : String(err),
      };
    } finally {
      unsubscribe();
      request.abortSignal.removeEventListener("abort", onAbort);
      this.activeAgents.delete(request.runId);
    }
  }

  async steer(runId: string, text: string): Promise<boolean> {
    const agent = this.activeAgents.get(runId);
    if (!agent) return false;
    agent.steer({
      role: "user",
      content: text,
      timestamp: Date.now(),
    });
    return true;
  }

  async followUp(runId: string, text: string): Promise<boolean> {
    const agent = this.activeAgents.get(runId);
    if (!agent) return false;
    agent.followUp({
      role: "user",
      content: text,
      timestamp: Date.now(),
    });
    return true;
  }

  async cancel(runId: string): Promise<void> {
    const agent = this.activeAgents.get(runId);
    if (agent) {
      agent.abort();
    }
  }
}
