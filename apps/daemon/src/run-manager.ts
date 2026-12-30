import { mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  appendMessage,
  appendRunEvent,
  createApproval,
  createKnowledgeDoc,
  createRun,
  createScheduledTask,
  finishRun,
  getSession,
  getWorkspace,
  listMessages,
  listScheduledTasks,
  type StoredRunEvent,
  searchKnowledgeDocs,
  updateSession,
  updateSessionEngineKind,
  updateSessionExternalId,
} from "@lumi-desktop/db";
import type {
  LumiAgentEngine,
  McpHttpServerConfig,
  SecretResolver,
} from "@lumi-desktop/engine-core";
import {
  type ApprovalKind,
  type EngineKind,
  type ExecutionTarget,
  type LumiRunEvent,
  type ModelConfig,
  makeId,
} from "@lumi-desktop/shared";
import { listBuiltinSkills, loadBuiltinSkill } from "@lumi-desktop/tools-lumi";
import type { LumiCloudAccountStore } from "./lumi-cloud.ts";
import { normalizeProposePublishInput } from "./publish-approval-normalizer.ts";
import type { InMemorySecretStore } from "./secrets.ts";

export type RunEventListener = (stored: StoredRunEvent) => void;

const DEFAULT_SYSTEM_PROMPT = `你是 Lumi Desktop 的海外社媒 AI 运营助手，运行在用户的本机。
工作原则：
1. 充分利用本机工作区里的视频、图片、字幕素材：优先用 list_workspace_media / probe_media / extract_video_frames / run_workspace_bash 完成本机分析与剪辑，不把大文件往云端搬。
2. 写作与运营前先检索品牌知识库（search_knowledge），并按需加载内置专业技能手册（list_skills / load_skill，如 reels_scripting、platform_adapter、publishing、review、comment_reply）。
3. 发布前务必调用 platform_capability 和 review_content 检查字数上限与合规风险。
4. 所有对外发布和评论回复一律通过 propose_publish / propose_comment_reply 生成待签核卡，绝不伪造已发布或已回复。
5. 需要定期重复执行的运营工作，可用 create_scheduled_task 帮用户建本地定时任务。
6. 回复用短句、具体事实、明确下一步，不出现底层技术术语。`;

function isDefaultSessionTitle(title: string): boolean {
  const t = title.trim();
  return !t || t === "默认对话" || t === "新对话" || /^对话\s*\d+$/.test(t);
}

function deriveAutoSessionTitle(prompt: string): string {
  const lines = prompt
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => Boolean(l) && !/^(引用素材|引用文件|引用目录|目标账号|参考文档)[：:]/.test(l));
  const first = (lines[0] ?? prompt.trim())
    .replace(/^\/[a-zA-Z0-9_-]+\s*/, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!first) return "新对话";
  return Array.from(first).slice(0, 28).join("");
}

export class RunManager {
  private readonly listeners = new Map<string, Set<RunEventListener>>();
  private readonly activeRuns = new Map<
    string,
    { engine: LumiAgentEngine; abort: AbortController; workspaceId: string; sessionId: string }
  >();
  private readonly syncedKnowledgeDigest = new Map<string, string>();

  constructor(
    private readonly sqlite: DatabaseSync,
    private readonly engines: Map<EngineKind, LumiAgentEngine>,
    private readonly secrets: InMemorySecretStore,
    private readonly lumiCloud?: LumiCloudAccountStore,
    private readonly mcpOptions?: { daemonSelfUrl: string; mcpAuthToken: string },
  ) {}

  /**
   * 统一计算会话应挂载的 MCP 清单（供 runtime-state 预热和实际回合共用，
   * 确保下拉框探测与首次对话挂载一致，避免 ACP / Claude / Codex 会话被反复强杀重建）。
   */
  async resolveSessionMcpServers(
    workspaceId: string,
    sessionId: string,
  ): Promise<McpHttpServerConfig[]> {
    if (!this.mcpOptions) return [];
    const base = this.mcpOptions.daemonSelfUrl;
    const token = this.mcpOptions.mcpAuthToken;
    const encWs = encodeURIComponent(workspaceId);
    const encSes = encodeURIComponent(sessionId);
    const mcpServers: McpHttpServerConfig[] = [
      {
        name: "lumi",
        url: `${base}/mcp/lumi/${encWs}?sessionId=${encSes}`,
        authToken: token,
      },
    ];
    if (this.lumiCloud?.isSignedIn()) {
      const cloudMcpCaps = await this.lumiCloud.fetchWorkspaceCloudMcpCapabilities(workspaceId);
      if (cloudMcpCaps.cloudMcpSupported) {
        mcpServers.push({
          name: "lumi-cloud",
          url: `${base}/mcp/cloud/${encWs}/lumi`,
          authToken: token,
        });
        if (cloudMcpCaps.hasMetaAds) {
          mcpServers.push({
            name: "meta-ads",
            url: `${base}/mcp/cloud/${encWs}/meta-ads`,
            authToken: token,
          });
        }
        if (cloudMcpCaps.hasTiktokAds) {
          mcpServers.push({
            name: "tiktok-ads",
            url: `${base}/mcp/cloud/${encWs}/tiktok-ads`,
            authToken: token,
          });
        }
      }
      if (cloudMcpCaps.customSlugs.length > 0) {
        const customEncWs = encodeURIComponent(cloudMcpCaps.customProxyWorkspaceId ?? workspaceId);
        for (const slug of cloudMcpCaps.customSlugs) {
          mcpServers.push({
            name: `custom-${slug}`,
            url: `${base}/mcp/cloud/${customEncWs}/custom/${encodeURIComponent(slug)}`,
            authToken: token,
          });
        }
      }
    }
    return mcpServers;
  }

  subscribe(runId: string, listener: RunEventListener): () => void {
    let set = this.listeners.get(runId);
    if (!set) {
      set = new Set();
      this.listeners.set(runId, set);
    }
    set.add(listener);
    return () => {
      set?.delete(listener);
      if (set && set.size === 0) {
        this.listeners.delete(runId);
      }
    };
  }

  getActiveRunIdForSession(sessionId: string): string | null {
    for (const [runId, meta] of this.activeRuns.entries()) {
      if (meta.sessionId === sessionId) return runId;
    }
    return null;
  }

  notifyApprovalCreated(input: {
    sessionId: string;
    runId?: string | null;
    approvalId: string;
    kind: ApprovalKind;
    summary: string;
  }): void {
    const runId = input.runId ?? this.getActiveRunIdForSession(input.sessionId);
    if (!runId || !this.activeRuns.has(runId)) return;
    this.emit({
      type: "approval_created",
      runId,
      approvalId: input.approvalId,
      kind: input.kind,
      summary: input.summary,
      at: Date.now(),
    });
  }

  private emit(event: LumiRunEvent): StoredRunEvent {
    const stored = appendRunEvent(this.sqlite, event);
    const set = this.listeners.get(event.runId);
    if (set) {
      for (const listener of set) {
        listener(stored);
      }
    }
    return stored;
  }

  startTurn(input: {
    sessionId: string;
    prompt: string;
    engineOverride?: EngineKind;
    modelOverride?: ModelConfig;
    externalModelId?: string | null;
    executionTarget?: ExecutionTarget;
    wslDistro?: string;
    isTaskRun?: boolean;
    onSettled?: (result: { status: string; assistantText: string; errorMessage?: string }) => void;
  }): { runId: string } {
    const session = getSession(this.sqlite, input.sessionId);
    if (!session) throw new Error(`找不到会话: ${input.sessionId}`);
    const workspace = getWorkspace(this.sqlite, session.workspaceId);
    if (!workspace) throw new Error(`找不到工作区: ${session.workspaceId}`);

    const engineKind = input.engineOverride ?? session.engineKind ?? workspace.defaultEngine;
    const engine = this.engines.get(engineKind);
    if (!engine) throw new Error(`不支持的引擎类型: ${engineKind}`);

    // 若用户切换了引擎类型，同步记录在会话上并清空旧引擎的外部会话 ID，防止跨引擎误用 resume ID
    let externalSessionId = session.externalSessionId;
    if (session.engineKind !== engineKind) {
      updateSessionEngineKind(this.sqlite, session.id, engineKind);
      updateSessionExternalId(this.sqlite, session.id, null);
      externalSessionId = null;
    }

    const runId = makeId("run");
    const history = listMessages(this.sqlite, session.id)
      .filter(
        (m): m is typeof m & { role: "user" | "assistant" } =>
          m.role === "user" || m.role === "assistant",
      )
      .map((m) => ({
        role: m.role,
        content: m.contentText,
        createdAt: m.createdAt,
      }));

    // 首轮普通对话自动按首句生成会话标题；用户追问定时任务会话时自动提升为普通对话
    if (!input.isTaskRun) {
      const sessionPatch: { title?: string; kind?: "chat" | "task" } = {};
      if (history.length === 0 && isDefaultSessionTitle(session.title)) {
        sessionPatch.title = deriveAutoSessionTitle(input.prompt);
      }
      if (session.kind === "task") {
        sessionPatch.kind = "chat";
      }
      if (Object.keys(sessionPatch).length > 0) {
        updateSession(this.sqlite, session.id, sessionPatch);
      }
    }

    appendMessage(this.sqlite, {
      sessionId: session.id,
      runId,
      role: "user",
      contentText: input.prompt,
    });

    createRun(this.sqlite, {
      id: runId,
      sessionId: session.id,
      workspaceId: workspace.id,
      engineKind,
      prompt: input.prompt,
    });

    const abort = new AbortController();
    this.activeRuns.set(runId, { engine, abort, workspaceId: workspace.id, sessionId: session.id });

    const model = input.modelOverride ?? workspace.defaultModel;

    void (async () => {
      try {
        // 如果用户以 `/skill_name` 开头（严格边界，避免误伤 /usr/local/bin 路径），自动加载内置或云端自定义技能
        let skillInjectSection = "";
        const slashMatch = /^\/([a-zA-Z0-9_-]+)(?=\s|$)/.exec(input.prompt.trim());
        const requestedSkillSlug = slashMatch?.[1] ?? null;
        if (requestedSkillSlug) {
          const loaded = loadBuiltinSkill(requestedSkillSlug);
          if (loaded) {
            skillInjectSection = `\n\n## 当前用户已激活运营技能：/${loaded.meta.name}\n${loaded.content.slice(0, 12_000)}`;
          }
        }

        const availableSkillsLine = listBuiltinSkills()
          .map((s) => s.name)
          .join(", ");

        // 复用 Lumi 云端品牌知识库与社媒账号：同步只读镜像到工作区 .lumi/knowledge/ 并注入上下文
        let cloudContextSection = "";
        let cloudKnowledgeDocs: Array<{
          filename: string;
          area: string;
          title: string;
          summary: string;
          content: string;
        }> = [];
        const [mcpServers, cloudData, customSkills] = await Promise.all([
          this.resolveSessionMcpServers(workspace.id, session.id),
          this.lumiCloud?.isSignedIn()
            ? Promise.all([
                this.lumiCloud.fetchWorkspaceKnowledge(workspace.id),
                this.lumiCloud.fetchWorkspaceConnections(workspace.id),
              ])
            : Promise.resolve(null),
          requestedSkillSlug && !skillInjectSection && this.lumiCloud?.isSignedIn()
            ? this.lumiCloud.fetchWorkspaceCustomSkills(workspace.id)
            : Promise.resolve([]),
        ]);

        if (requestedSkillSlug && !skillInjectSection && customSkills.length > 0) {
          const matchedCustom = customSkills.find(
            (s) => s.slug.toLowerCase() === requestedSkillSlug.toLowerCase(),
          );
          if (matchedCustom) {
            skillInjectSection = `\n\n## 当前用户已激活租户自定义技能：/${matchedCustom.slug}（${matchedCustom.title}）\n${matchedCustom.body.slice(0, 12_000)}`;
          }
        }

        if (cloudData) {
          const [kbDocs, conns] = cloudData;
          cloudKnowledgeDocs = kbDocs;
          if (kbDocs.length > 0) {
            const digest = kbDocs.map((d) => `${d.filename}:${d.content.length}`).join("|");
            if (this.syncedKnowledgeDigest.get(workspace.id) !== digest) {
              try {
                const kbDir = join(workspace.rootDir, ".lumi", "knowledge");
                mkdirSync(kbDir, { recursive: true });
                for (const doc of kbDocs) {
                  const safeName = basename(doc.filename).replace(/[^a-zA-Z0-9._-]/g, "_");
                  if (safeName) {
                    writeFileSync(join(kbDir, safeName), doc.content, "utf-8");
                  }
                }
                this.syncedKnowledgeDigest.set(workspace.id, digest);
              } catch {
                // 目录不可写时不阻塞回合
              }
            }
            const kbSummaryLines = kbDocs
              .slice(0, 12)
              .map(
                (d) =>
                  `- [${d.area}] ${d.title}（.lumi/knowledge/${basename(d.filename)}）：${d.summary.slice(0, 140)}`,
              );
            cloudContextSection += `\n\n## 当前品牌云端知识库（已同步至工作区 .lumi/knowledge/）\n${kbSummaryLines.join("\n")}`;
          }
          const activeConns = conns.filter((c) => !c.disabled);
          if (activeConns.length > 0) {
            const connLines = activeConns
              .slice(0, 20)
              .map(
                (c) => `- ${c.platform}: ${c.displayName}${c.username ? ` (@${c.username})` : ""}`,
              );
            cloudContextSection += `\n\n## 当前品牌已绑定海外社媒账号\n${connLines.join("\n")}`;
          }
        }

        // 记录结构化思考与工具轨迹，回合结束一并持久化到 SQLite messages.meta_json（切会话/刷新不丢）
        let thinkingAcc = "";
        const persistedTools: Array<{
          id: string;
          name: string;
          status: "running" | "ok" | "error";
          summary?: string;
        }> = [];

        // 若本次回合为外部运行时显式指定了模型（如定时任务或全局默认配置），在 runTurn 前写入 desiredConfig
        if (
          engineKind !== "pi" &&
          input.externalModelId &&
          input.externalModelId !== "default" &&
          engine.setSessionConfig
        ) {
          await engine
            .setSessionConfig(session.id, workspace.rootDir, { model: input.externalModelId })
            .catch(() => undefined);
        }

        // 登录 Lumi 且未填本机 OpenRouter Key 时，Lumi 内置运行时自动走云端模型代理（复用租户月度额度）
        let effectiveModel = model;
        let effectiveSecrets: SecretResolver = this.secrets;
        if (
          engineKind === "pi" &&
          model.provider === "openrouter" &&
          !this.secrets.hasProviderApiKey("openrouter") &&
          this.lumiCloud?.isSignedIn() &&
          this.mcpOptions
        ) {
          const cloudWsId = this.lumiCloud.resolveCloudWorkspaceIdForProxy(workspace.id);
          if (cloudWsId) {
            const proxyToken = this.mcpOptions.mcpAuthToken;
            effectiveModel = {
              ...model,
              wireApi: "anthropic-messages",
              baseUrl: `${this.mcpOptions.daemonSelfUrl}/llm/cloud/${encodeURIComponent(cloudWsId)}`,
            };
            effectiveSecrets = {
              getProviderApiKey: (provider) => {
                const local = this.secrets.getProviderApiKey(provider);
                if (local) return local;
                if (provider === "openrouter") return proxyToken;
                return undefined;
              },
            };
          }
        }

        const result = await engine.runTurn({
          runId,
          workspaceId: workspace.id,
          sessionId: session.id,
          workspaceDir: workspace.rootDir,
          extraMountDirs: workspace.extraMountDirs,
          prompt: input.prompt,
          history,
          model: effectiveModel,
          executionTarget: input.executionTarget,
          wslDistro: input.wslDistro,
          systemPrompt: `${DEFAULT_SYSTEM_PROMPT}\n\n当前品牌空间：${workspace.name}${workspace.brandTag ? `（${workspace.brandTag}）` : ""}\n本机素材目录：${workspace.rootDir}\n内置运营技能清单：${availableSkillsLine}${cloudContextSection}${skillInjectSection}`,
          secrets: effectiveSecrets,
          mcpServers: mcpServers.length > 0 ? mcpServers : undefined,
          externalSessionId,
          onExternalSessionId: (extId) => {
            if (extId && extId !== externalSessionId) {
              externalSessionId = extId;
              updateSessionExternalId(this.sqlite, session.id, extId);
            }
          },
          knowledge: {
            search: (query) => {
              const q = query.trim().toLowerCase();
              const now = Date.now();
              const cloudMatches = cloudKnowledgeDocs
                .filter(
                  (d) =>
                    !q ||
                    d.title.toLowerCase().includes(q) ||
                    d.content.toLowerCase().includes(q) ||
                    d.filename.toLowerCase().includes(q),
                )
                .slice(0, 6)
                .map((d) => ({
                  doc: {
                    id: d.filename,
                    workspaceId: workspace.id,
                    category: "brand_profile" as const,
                    title: d.title,
                    content: d.content,
                    createdAt: now,
                    updatedAt: now,
                  },
                  snippets: [d.summary || d.content.slice(0, 220)],
                }));
              if (cloudMatches.length > 0) return cloudMatches;
              return searchKnowledgeDocs(this.sqlite, workspace.id, query);
            },
            save: (doc) =>
              createKnowledgeDoc(this.sqlite, {
                id: makeId("kno"),
                workspaceId: workspace.id,
                category: doc.category,
                title: doc.title,
                content: doc.content,
              }),
          },
          tasks: {
            list: () => listScheduledTasks(this.sqlite, workspace.id),
            create: (task) =>
              createScheduledTask(this.sqlite, {
                id: makeId("tsk"),
                workspaceId: workspace.id,
                name: task.name,
                prompt: task.prompt,
                intervalMinutes: task.intervalMinutes,
              }),
          },
          approvals: {
            createPublishApproval: async (prop) => {
              const approvalId = makeId("apr");
              const normalized = await normalizeProposePublishInput({
                rawArgs: prop.payload as unknown as Record<string, unknown>,
                workspace,
                lumiCloud: this.lumiCloud,
              });
              const card = createApproval(this.sqlite, {
                id: approvalId,
                workspaceId: prop.workspaceId,
                sessionId: prop.sessionId,
                runId: prop.runId,
                kind: "social_publish",
                idempotencyKey: `pub_${approvalId}`,
                summary: normalized.ok ? normalized.summary : prop.summary,
                frozenPayload: normalized.ok ? normalized.payload : prop.payload,
              });
              return {
                approvalId: card.id,
                kind: "social_publish",
                summary: card.summary,
              };
            },
            createCommentReplyApproval: async (prop) => {
              const approvalId = makeId("apr");
              const card = createApproval(this.sqlite, {
                id: approvalId,
                workspaceId: prop.workspaceId,
                sessionId: prop.sessionId,
                runId: prop.runId,
                kind: "comment_reply",
                idempotencyKey: `cmt_${prop.payload.commentId}_${approvalId}`,
                summary: prop.summary,
                frozenPayload: prop.payload,
              });
              return {
                approvalId: card.id,
                kind: "comment_reply",
                summary: card.summary,
              };
            },
          },
          abortSignal: abort.signal,
          onEvent: (ev) => {
            if (ev.type === "thinking_delta") {
              thinkingAcc += ev.delta;
            } else if (ev.type === "tool_start") {
              persistedTools.push({ id: ev.toolCallId, name: ev.toolName, status: "running" });
            } else if (ev.type === "tool_end") {
              const target = persistedTools.find((t) => t.id === ev.toolCallId);
              if (target) {
                target.status = ev.isError ? "error" : "ok";
                target.summary = ev.summary;
              } else {
                persistedTools.push({
                  id: ev.toolCallId,
                  name: ev.toolName,
                  status: ev.isError ? "error" : "ok",
                  summary: ev.summary,
                });
              }
            }
            this.emit(ev);
          },
        });

        if (result.externalSessionId && result.externalSessionId !== externalSessionId) {
          updateSessionExternalId(this.sqlite, session.id, result.externalSessionId);
        }

        const hasStructuredTrace = Boolean(thinkingAcc.trim() || persistedTools.length > 0);
        if (result.assistantText.trim() || hasStructuredTrace) {
          appendMessage(this.sqlite, {
            sessionId: session.id,
            runId,
            role: "assistant",
            contentText:
              result.assistantText.trim() ||
              (result.errorMessage ? `执行未完成：${result.errorMessage}` : "已完成工具调用。"),
            meta: {
              status: result.status,
              engineKind,
              ...(thinkingAcc.trim() ? { thinking: thinkingAcc.slice(0, 16_000) } : {}),
              ...(persistedTools.length > 0 ? { toolTraces: persistedTools } : {}),
              ...(result.errorMessage ? { error: result.errorMessage } : {}),
            },
          });
        }

        finishRun(this.sqlite, runId, result.status, result.errorMessage);
        this.emit({
          type: "run_done",
          runId,
          status: result.status,
          error: result.errorMessage,
          at: Date.now(),
        });
        input.onSettled?.({
          status: result.status,
          assistantText: result.assistantText,
          errorMessage: result.errorMessage,
        });
      } catch (err) {
        const errorMessage = err instanceof Error ? err.message : String(err);
        finishRun(this.sqlite, runId, "failed", errorMessage);
        this.emit({
          type: "run_done",
          runId,
          status: "failed",
          error: errorMessage,
          at: Date.now(),
        });
        input.onSettled?.({ status: "failed", assistantText: "", errorMessage });
      } finally {
        this.activeRuns.delete(runId);
      }
    })();

    return { runId };
  }

  async steer(runId: string, text: string): Promise<boolean> {
    const active = this.activeRuns.get(runId);
    if (!active?.engine.steer) return false;
    const accepted = await active.engine.steer(runId, text);
    if (accepted) {
      this.emit({ type: "steer_accepted", runId, text, at: Date.now() });
    }
    return accepted;
  }

  async followUp(runId: string, text: string): Promise<boolean> {
    const active = this.activeRuns.get(runId);
    if (!active?.engine.followUp) return false;
    return active.engine.followUp(runId, text);
  }

  async cancel(runId: string): Promise<boolean> {
    const active = this.activeRuns.get(runId);
    if (!active) return false;
    active.abort.abort();
    await active.engine.cancel(runId);
    return true;
  }

  listActiveRunIds(): string[] {
    return [...this.activeRuns.keys()];
  }
}
