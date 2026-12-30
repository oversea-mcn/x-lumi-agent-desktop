import { randomBytes, timingSafeEqual } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, extname, join, relative, resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { Readable } from "node:stream";
import { IllegalTransition } from "@lumi-desktop/approvals";
import {
  createApproval,
  createKnowledgeDoc,
  createLocalTask,
  createScheduledTask,
  createSession,
  createWorkspace,
  deleteKnowledgeDoc,
  deleteLocalTask,
  deleteScheduledTask,
  deleteSession,
  getApproval,
  getAppSetting,
  getLocalTask,
  getRun,
  getSession,
  getWorkspace,
  listApprovals,
  listKnowledgeDocs,
  listLocalNotifications,
  listLocalTaskRuns,
  listLocalTasks,
  listMessages,
  listProviderConfigs,
  listRunEvents,
  listScheduledTasks,
  listSessions,
  listWorkspaces,
  markAllLocalNotificationsRead,
  markInterruptedExecutionsFailed,
  markLocalNotificationRead,
  OptimisticLockError,
  patchApprovalRecord,
  setAppSetting,
  transitionApproval,
  updateAllWorkspacesDefaultEngine,
  updateKnowledgeDoc,
  updateLocalTask,
  updatePendingApproval,
  updateScheduledTask,
  updateSession,
  updateWorkspace,
  upsertProviderConfig,
} from "@lumi-desktop/db";
import {
  AcpCliEngine,
  ClaudeSdkEngine,
  CodexAppServerEngine,
  catalogToRuntimeState,
  detectInstalledCliEngines,
  detectWslEnvironment,
  getCachedEngineCatalog,
  windowsPathToWsl,
} from "@lumi-desktop/engine-acp";
import type { LumiAgentEngine } from "@lumi-desktop/engine-core";
import { PiLumiEngine } from "@lumi-desktop/engine-pi";
import { assertPathWithinRoots } from "@lumi-desktop/sandbox";
import {
  BYOK_PROVIDERS,
  byokProviderSchema,
  commentReplyPayloadSchema,
  type EngineKind,
  engineKindSchema,
  executionTargetSchema,
  knowledgeCategorySchema,
  makeId,
  modelConfigSchema,
  PROVIDER_PRESETS,
} from "@lumi-desktop/shared";
import { LumiPathClient, listBuiltinSkills } from "@lumi-desktop/tools-lumi";
import { detectLocalMediaCapabilities, scanLocalMediaDir } from "@lumi-desktop/tools-media";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import { type ApprovalExecutor, LumiPathApprovalExecutor } from "./approval-executor.ts";
import {
  computeNextRunTimestamps,
  formatLocalScheduleLabel,
  type LocalTaskSchedule,
} from "./local-schedule.ts";
import { LumiCloudAccountStore } from "./lumi-cloud.ts";
import { handleLumiMcpRpc } from "./mcp-server.ts";
import { RunManager } from "./run-manager.ts";
import { InMemorySecretStore } from "./secrets.ts";
import {
  deriveIntervalMinutes,
  LocalTaskScheduler,
  parseStoredSchedule,
  resolveScheduleInput,
  toTaskItemDto,
  toTaskRunItemDto,
} from "./task-scheduler.ts";

export interface DaemonAppOptions {
  sqlite: DatabaseSync;
  secrets?: InMemorySecretStore;
  piEngine?: LumiAgentEngine;
  approvalExecutor?: ApprovalExecutor;
  lumiCloud?: LumiCloudAccountStore;
  daemonSelfUrl?: string;
  mcpAuthToken?: string;
}

const createWorkspaceBodySchema = z.object({
  name: z.string().trim().min(1).max(120),
  brandTag: z.string().trim().max(60).optional(),
  rootDir: z.string().trim().min(1),
  extraMountDirs: z.array(z.string().trim().min(1)).optional(),
  defaultEngine: engineKindSchema.optional(),
  defaultModel: modelConfigSchema.optional(),
});

const updateWorkspaceBodySchema = createWorkspaceBodySchema.partial();

const createSessionBodySchema = z.object({
  title: z.string().trim().min(1).max(120).default("新对话"),
  engineKind: engineKindSchema.optional(),
  parentSessionId: z.string().trim().min(1).optional(),
});

const startTurnBodySchema = z.object({
  prompt: z.string().trim().min(1).max(32_000),
  engineKind: engineKindSchema.optional(),
  model: modelConfigSchema.optional(),
  executionTarget: executionTargetSchema.optional(),
  wslDistro: z.string().trim().min(1).max(80).optional(),
});

const providerConfigBodySchema = z.object({
  baseUrl: z.string().trim().url().optional(),
  defaultModel: z.string().trim().min(1).max(200).optional(),
  apiKey: z.string().optional(),
});

const approvalActionBodySchema = z.object({
  version: z.number().int().positive(),
  by: z.string().trim().min(1).default("owner"),
  reason: z.string().trim().max(500).optional(),
});

const approvalPatchBodySchema = z.object({
  version: z.number().int().positive().optional(),
  payload: z.object({
    title: z.string().optional(),
    body: z.string().optional(),
    hashtags: z.array(z.string()).optional(),
    coverLocalPath: z.string().nullable().optional(),
    coverUrl: z.string().nullable().optional(),
    scheduleAt: z.string().nullable().optional(),
    why: z.string().optional(),
    targets: z
      .array(
        z.object({
          connectionId: z.string().min(1),
          platform: z.string().min(1),
          handle: z.string().optional(),
          title: z.string().optional(),
          body: z.string().optional(),
          hashtags: z.array(z.string()).optional(),
          scheduleAt: z.string().nullable().optional(),
          options: z.record(z.string(), z.unknown()).optional(),
        }),
      )
      .optional(),
  }),
});

const createKnowledgeBodySchema = z.object({
  category: knowledgeCategorySchema.default("brand_profile"),
  title: z.string().trim().min(1).max(160),
  content: z.string().trim().min(1).max(50_000),
});

const updateKnowledgeBodySchema = createKnowledgeBodySchema.partial();

const createTaskBodySchema = z.object({
  name: z.string().trim().min(1).max(120),
  prompt: z.string().trim().min(1).max(8000),
  intervalMinutes: z.number().int().min(10).max(43_200).default(1440),
  enabled: z.boolean().default(true),
});

const updateTaskBodySchema = createTaskBodySchema.partial();

const MIME_BY_EXT: Record<string, string> = {
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
  ".mkv": "video/x-matroska",
  ".m4v": "video/x-m4v",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".m4a": "audio/mp4",
  ".srt": "text/plain; charset=utf-8",
  ".vtt": "text/vtt; charset=utf-8",
  ".pdf": "application/pdf",
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".markdown": "text/markdown; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
};

export function createDaemonApp(options: DaemonAppOptions) {
  const { sqlite } = options;
  const secrets = options.secrets ?? new InMemorySecretStore();
  const lumiCloud = options.lumiCloud ?? new LumiCloudAccountStore();
  const approvalExecutor =
    options.approvalExecutor ?? new LumiPathApprovalExecutor(secrets, { sqlite, lumiCloud });
  const lumipathClient = new LumiPathClient({
    getToken: () => secrets.getLumipathToken() ?? process.env.LUMIPATH_API_TOKEN,
  });
  const daemonPort = Number.parseInt(process.env.LUMI_DAEMON_PORT ?? "18700", 10);
  const daemonSelfUrl = (options.daemonSelfUrl ?? `http://127.0.0.1:${daemonPort}`).replace(
    /\/$/,
    "",
  );
  const mcpAuthToken = options.mcpAuthToken ?? randomBytes(24).toString("hex");

  const engines = new Map<EngineKind, LumiAgentEngine>([
    ["pi", options.piEngine ?? new PiLumiEngine()],
    ["acp-claude", new ClaudeSdkEngine()],
    ["acp-codex", new CodexAppServerEngine()],
    ["acp-antigravity", new AcpCliEngine("acp-antigravity")],
    ["acp-gemini", new AcpCliEngine("acp-gemini")],
  ]);

  const runManager = new RunManager(sqlite, engines, secrets, lumiCloud, {
    daemonSelfUrl,
    mcpAuthToken,
  });
  const taskScheduler = new LocalTaskScheduler(sqlite, runManager);

  const app = new Hono();
  app.use(
    "*",
    cors({
      origin: (origin) => {
        if (!origin) return "*";
        if (
          origin.startsWith("http://localhost:") ||
          origin.startsWith("http://127.0.0.1:") ||
          origin.startsWith("file://")
        ) {
          return origin;
        }
        return "";
      },
      allowMethods: ["GET", "POST", "PATCH", "PUT", "DELETE", "OPTIONS"],
      allowHeaders: [
        "content-type",
        "last-event-id",
        "range",
        "x-lumi-mcp-token",
        "mcp-session-id",
      ],
    }),
  );

  // 本地 Streamable HTTP Lumi MCP 服务端（供 Antigravity / Claude Code / Codex / Gemini 挂载）
  const verifyMcpToken = (headerVal: string | undefined): boolean => {
    if (!headerVal) return false;
    const a = Buffer.from(headerVal);
    const b = Buffer.from(mcpAuthToken);
    return a.length === b.length && timingSafeEqual(a, b);
  };

  app.post("/mcp/lumi/:workspaceId", async (c) => {
    if (!verifyMcpToken(c.req.header("x-lumi-mcp-token"))) {
      return c.json({ error: "Unauthorized MCP request" }, 401);
    }
    const workspaceId = c.req.param("workspaceId");
    const sessionId = c.req.query("sessionId") || undefined;
    const runId = c.req.query("runId") || undefined;
    const mcpDeps = {
      sqlite,
      lumiCloud,
      resolveActiveRunId: (sid: string) => runManager.getActiveRunIdForSession(sid),
      onApprovalCreated: (ev: Parameters<typeof runManager.notifyApprovalCreated>[0]) =>
        runManager.notifyApprovalCreated(ev),
    };
    const payload = await c.req.json().catch(() => null);
    if (Array.isArray(payload)) {
      const results = await Promise.all(
        payload.map((msg) => handleLumiMcpRpc(mcpDeps, { workspaceId, sessionId, runId }, msg)),
      );
      const bodies = results.map((r) => r.body).filter((b) => b !== undefined);
      if (bodies.length === 0) return c.body(null, 202);
      return c.json(bodies, 200);
    }
    const res = await handleLumiMcpRpc(mcpDeps, { workspaceId, sessionId, runId }, payload);
    if (res.status === 202 || res.body === undefined) {
      return c.body(null, 202);
    }
    return c.json(res.body, res.status as 200 | 400);
  });

  app.get("/mcp/lumi/:workspaceId", (c) => {
    if (!verifyMcpToken(c.req.header("x-lumi-mcp-token"))) {
      return c.json({ error: "Unauthorized MCP request" }, 401);
    }
    return c.body(null, 405);
  });

  app.delete("/mcp/lumi/:workspaceId", (c) => {
    if (!verifyMcpToken(c.req.header("x-lumi-mcp-token"))) {
      return c.json({ error: "Unauthorized MCP request" }, 401);
    }
    return c.body(null, 204);
  });

  // 云端 MCP 本地安全流式代理（零缓冲透传 SSE / JSON，防止 Streamable HTTP 长连接阻塞 session/new）
  const forwardCloudMcp = async (
    c: {
      req: {
        method: string;
        raw: Request;
        header: (name: string) => string | undefined;
        arrayBuffer: () => Promise<ArrayBuffer>;
      };
      json: (data: unknown, status?: number) => Response;
    },
    apiPath: string,
  ) => {
    if (!verifyMcpToken(c.req.header("x-lumi-mcp-token"))) {
      return c.json({ error: "Unauthorized MCP request" }, 401);
    }
    const method = c.req.method.toUpperCase();
    const hasBody = method !== "GET" && method !== "HEAD" && method !== "DELETE";
    const body = hasBody ? await c.req.arrayBuffer() : null;
    const extraHeaders: Record<string, string> = {};
    const accept = c.req.header("accept");
    const mcpSid = c.req.header("mcp-session-id");
    const lastEv = c.req.header("last-event-id");
    const protoVer = c.req.header("mcp-protocol-version");
    if (accept) extraHeaders.accept = accept;
    if (mcpSid) extraHeaders["mcp-session-id"] = mcpSid;
    if (lastEv) extraHeaders["last-event-id"] = lastEv;
    if (protoVer) extraHeaders["mcp-protocol-version"] = protoVer;

    // 兼容单测仅 mock proxyRequest 的场景
    if (Object.hasOwn(lumiCloud, "proxyRequest") && !Object.hasOwn(lumiCloud, "proxyStream")) {
      const res = await lumiCloud.proxyRequest({
        method,
        apiPath,
        body,
        contentType: c.req.header("content-type") ?? null,
        extraHeaders,
      });
      const outHeaders: Record<string, string> = { "content-type": res.contentType };
      if (res.mcpSessionId) outHeaders["mcp-session-id"] = res.mcpSessionId;
      return new Response(res.body, { status: res.status, headers: outHeaders });
    }

    const res = await lumiCloud.proxyStream({
      method,
      apiPath,
      body,
      contentType: c.req.header("content-type") ?? null,
      extraHeaders,
      signal: c.req.raw.signal,
    });
    const outHeaders: Record<string, string> = { "content-type": res.contentType };
    if (res.mcpSessionId) outHeaders["mcp-session-id"] = res.mcpSessionId;
    if (res.contentType.includes("text/event-stream")) {
      outHeaders["cache-control"] = "no-cache, no-transform";
    }
    return new Response(res.bodyStream, { status: res.status, headers: outHeaders });
  };

  app.all("/mcp/cloud/:workspaceId/custom/:slug", async (c) => {
    const wsId = encodeURIComponent(c.req.param("workspaceId"));
    const slug = encodeURIComponent(c.req.param("slug"));
    return forwardCloudMcp(c, `workspaces/${wsId}/mcp/custom/${slug}`);
  });

  app.all("/mcp/cloud/:workspaceId/:target", async (c) => {
    const target = c.req.param("target");
    if (target !== "lumi" && target !== "meta-ads" && target !== "tiktok-ads") {
      return c.json({ error: "未知的云端 MCP 目标" }, 404);
    }
    const wsId = encodeURIComponent(c.req.param("workspaceId"));
    return forwardCloudMcp(c, `workspaces/${wsId}/mcp/${target}`);
  });

  // Lumi 内置运行时云端流式模型代理（校验本机进程内随机 Token，注入云端登录 Cookie 走租户额度）
  const forwardCloudLlm = async (
    c: {
      req: {
        raw: Request;
        header: (name: string) => string | undefined;
        arrayBuffer: () => Promise<ArrayBuffer>;
      };
      json: (data: unknown, status?: number) => Response;
    },
    apiPath: string,
  ) => {
    if (!verifyMcpToken(c.req.header("x-api-key") ?? c.req.header("x-lumi-mcp-token"))) {
      return c.json({ error: "Unauthorized LLM proxy request" }, 401);
    }
    const body = await c.req.arrayBuffer();
    const extraHeaders: Record<string, string> = {};
    const accept = c.req.header("accept");
    const anthropicVersion = c.req.header("anthropic-version");
    const anthropicBeta = c.req.header("anthropic-beta");
    const sessionId = c.req.header("x-session-id");
    if (accept) extraHeaders.accept = accept;
    if (anthropicVersion) extraHeaders["anthropic-version"] = anthropicVersion;
    if (anthropicBeta) extraHeaders["anthropic-beta"] = anthropicBeta;
    if (sessionId) extraHeaders["x-session-id"] = sessionId;

    const res = await lumiCloud.proxyStream({
      method: "POST",
      apiPath,
      body,
      contentType: c.req.header("content-type") ?? "application/json",
      extraHeaders,
      signal: c.req.raw.signal,
      connectTimeoutMs: 120_000,
    });
    const outHeaders: Record<string, string> = { "content-type": res.contentType };
    if (res.contentType.includes("text/event-stream")) {
      outHeaders["cache-control"] = "no-cache, no-transform";
    }
    return new Response(res.bodyStream, { status: res.status, headers: outHeaders });
  };

  app.post("/llm/cloud/:workspaceId/v1/messages", async (c) => {
    const wsId = encodeURIComponent(c.req.param("workspaceId"));
    return forwardCloudLlm(c, `workspaces/${wsId}/llm/v1/messages`);
  });

  app.post("/llm/cloud/:workspaceId/v1/messages/count_tokens", async (c) => {
    const wsId = encodeURIComponent(c.req.param("workspaceId"));
    return forwardCloudLlm(c, `workspaces/${wsId}/llm/v1/messages/count_tokens`);
  });

  const isWslGuest = process.platform === "linux" && Boolean(process.env.WSL_DISTRO_NAME);
  let cachedHealthCaps: {
    at: number;
    data: {
      media: Awaited<ReturnType<typeof detectLocalMediaCapabilities>>;
      wsl: Awaited<ReturnType<typeof detectWslEnvironment>>;
      cliEngines: Awaited<ReturnType<typeof detectInstalledCliEngines>>;
    };
  } | null = null;
  let healthCapsInFlight: Promise<{
    media: Awaited<ReturnType<typeof detectLocalMediaCapabilities>>;
    wsl: Awaited<ReturnType<typeof detectWslEnvironment>>;
    cliEngines: Awaited<ReturnType<typeof detectInstalledCliEngines>>;
  }> | null = null;
  const HEALTH_CAPS_TTL_MS = 60_000;

  // 极速探活端点（零子进程派生，<1ms，供 Electron 看门狗与升级版本校验使用）
  app.get("/ping", (c) =>
    c.json({
      ok: true,
      hostKind: isWslGuest ? "wsl" : "local",
      buildId: process.env.LUMI_DAEMON_BUILD_ID ?? null,
      activeRuns: runManager.listActiveRunIds().length,
    }),
  );

  // 供新版 Electron 在检测到旧版常驻 Daemon 时优雅接管退出（仅允许本机 Loopback，无运行中任务时立刻退出）
  app.post("/api/shutdown", (c) => {
    setTimeout(() => {
      process.exit(0);
    }, 30);
    return c.json({ ok: true });
  });

  app.get("/healthz", async (c) => {
    const forceRefresh = c.req.query("refresh") === "1";
    const now = Date.now();
    let caps =
      !forceRefresh && cachedHealthCaps && now - cachedHealthCaps.at < HEALTH_CAPS_TTL_MS
        ? cachedHealthCaps.data
        : null;
    if (!caps) {
      if (!healthCapsInFlight) {
        healthCapsInFlight = Promise.all([
          detectLocalMediaCapabilities(),
          detectWslEnvironment(),
          detectInstalledCliEngines({ refresh: forceRefresh }),
        ])
          .then(([media, wsl, cliEngines]) => {
            const data = { media, wsl, cliEngines };
            cachedHealthCaps = { at: Date.now(), data };
            return data;
          })
          .finally(() => {
            healthCapsInFlight = null;
          });
      }
      caps = await healthCapsInFlight;
    }
    return c.json({
      ok: true,
      platform: process.platform,
      arch: process.arch,
      hostKind: isWslGuest ? "wsl" : "local",
      wslDistro: process.env.WSL_DISTRO_NAME ?? null,
      activeRuns: runManager.listActiveRunIds().length,
      wsl: caps.wsl,
      media: caps.media,
      cliEngines: caps.cliEngines,
    });
  });

  app.post("/api/system/power-resume", (c) => {
    const recovered = markInterruptedExecutionsFailed(sqlite);
    return c.json({ ok: true, recoveredApprovals: recovered });
  });

  // 内置 22 个运营专业技能清单
  app.get("/api/skills", (c) => {
    const skills = listBuiltinSkills().map((s) => ({
      name: s.name,
      description: s.description,
    }));
    return c.json({ skills });
  });

  // 模型服务与凭据配置（绝不回传明文 Key）
  app.get("/api/providers", (c) => {
    const stored = new Map(listProviderConfigs(sqlite).map((r) => [r.provider, r]));
    const items = BYOK_PROVIDERS.map((id) => {
      const preset = PROVIDER_PRESETS[id];
      const saved = stored.get(id);
      const hasLocalKey = secrets.hasProviderApiKey(id);
      const cloudManaged =
        id === "openrouter" &&
        !hasLocalKey &&
        lumiCloud.isSignedIn() &&
        Boolean(lumiCloud.resolveCloudWorkspaceIdForProxy(""));
      return {
        provider: id,
        label: preset.label,
        requiresApiKey: preset.requiresApiKey,
        wireApi: preset.wireApi,
        baseUrl: saved?.baseUrl ?? preset.defaultBaseUrl,
        defaultModel: saved?.defaultModel ?? preset.defaultModel,
        hasApiKey: hasLocalKey || cloudManaged,
        cloudManaged,
      };
    });
    return c.json({
      providers: items,
      hasLumipathToken: lumipathClient.isConfigured(),
    });
  });

  app.put("/api/providers/:provider", async (c) => {
    const parsedId = byokProviderSchema.safeParse(c.req.param("provider"));
    if (!parsedId.success) return c.json({ error: "不支持的模型提供商" }, 400);
    const body = providerConfigBodySchema.safeParse(await c.req.json());
    if (!body.success) return c.json({ error: body.error.message }, 400);

    const provider = parsedId.data;
    const preset = PROVIDER_PRESETS[provider];
    if (body.data.apiKey !== undefined) {
      secrets.setProviderApiKey(provider, body.data.apiKey);
    }
    const saved = upsertProviderConfig(sqlite, {
      provider,
      baseUrl: body.data.baseUrl ?? preset.defaultBaseUrl,
      defaultModel: body.data.defaultModel ?? preset.defaultModel,
      hasApiKey: secrets.hasProviderApiKey(provider),
    });
    return c.json({ provider: saved });
  });

  app.put("/api/integrations/lumipath", async (c) => {
    const parsed = z.object({ token: z.string() }).safeParse(await c.req.json());
    if (!parsed.success) return c.json({ error: "参数错误" }, 400);
    secrets.setLumipathToken(parsed.data.token);
    return c.json({ ok: true, hasLumipathToken: lumipathClient.isConfigured() });
  });

  // Lumi 云端账号登录态同步（Google 注册/登录后由 Electron Main 经 DPAPI/Keychain 写入）
  app.get("/api/lumi-account", (c) => {
    return c.json(lumiCloud.getSnapshot());
  });

  app.put("/api/lumi-account/session", async (c) => {
    const parsed = z
      .object({
        siteOrigin: z.string().url(),
        cookieHeader: z.string().min(1),
      })
      .safeParse(await c.req.json());
    if (!parsed.success) return c.json({ error: "会话参数有误" }, 400);
    lumiCloud.setSession(parsed.data.siteOrigin, parsed.data.cookieHeader);
    const snapshot = await lumiCloud.sync();
    return c.json(snapshot);
  });

  app.post("/api/lumi-account/sync", async (c) => {
    const snapshot = await lumiCloud.sync();
    return c.json(snapshot);
  });

  app.delete("/api/lumi-account/session", (c) => {
    lumiCloud.clearSession();
    return c.json(lumiCloud.getSnapshot());
  });

  // Lumi 云端全业务透传代理（空间 Onboarding / 知识库 / 账号 / 发布签核 / 评论 / 广告 / 数据分析）
  app.all("/api/cloud/*", async (c) => {
    const reqUrl = new URL(c.req.url);
    const apiPath = reqUrl.pathname.replace(/^\/api\/cloud\/?/, "");
    const method = c.req.method.toUpperCase();
    const body =
      method !== "GET" && method !== "HEAD"
        ? await c.req.raw.arrayBuffer().catch(() => null)
        : null;
    const contentType = c.req.header("content-type") ?? null;

    const proxied = await lumiCloud.proxyRequest({
      method,
      apiPath,
      queryString: reqUrl.search,
      body,
      contentType,
    });
    return new Response(proxied.body, {
      status: proxied.status,
      headers: { "content-type": proxied.contentType },
    });
  });

  // LumiPath 社媒账号与评论（优先复用已同步的 Lumi 账号连接，未登录时回落独立凭证）
  app.get("/api/lumipath/accounts", async (c) => {
    const cloudSnap = lumiCloud.getSnapshot();
    if (cloudSnap.signedIn) {
      return c.json({ connected: true, accounts: cloudSnap.connections, source: "lumi-account" });
    }
    if (!lumipathClient.isConfigured()) {
      return c.json({ connected: false, accounts: [] });
    }
    try {
      const accounts = await lumipathClient.listAccounts();
      return c.json({ connected: true, accounts, source: "lumipath-token" });
    } catch (err) {
      return c.json({ connected: true, accounts: [], error: (err as Error).message }, 502);
    }
  });

  app.get("/api/lumipath/comments", async (c) => {
    if (!lumipathClient.isConfigured()) {
      return c.json({ connected: false, comments: [] });
    }
    try {
      const comments = await lumipathClient.listComments(c.req.query("accountId") || undefined);
      return c.json({ connected: true, comments });
    } catch (err) {
      return c.json({ connected: true, comments: [], error: (err as Error).message }, 502);
    }
  });

  const readDefaultRuntime = (): { engineKind: EngineKind; modelId: string | null } => {
    const saved = getAppSetting<{ engineKind?: unknown; modelId?: unknown }>(
      sqlite,
      "default_runtime",
    );
    const parsedEngine = engineKindSchema.safeParse(saved?.engineKind);
    const engineKind: EngineKind = parsedEngine.success ? parsedEngine.data : "pi";
    const modelId =
      typeof saved?.modelId === "string" && saved.modelId.trim() ? saved.modelId.trim() : null;
    return { engineKind, modelId };
  };

  app.get("/api/settings/default-runtime", (c) => {
    return c.json(readDefaultRuntime());
  });

  app.put("/api/settings/default-runtime", async (c) => {
    const parsed = z
      .object({
        engineKind: engineKindSchema,
        modelId: z.string().trim().min(1).max(160).nullable().optional(),
      })
      .safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "运行时配置格式有误" }, 400);
    const next = {
      engineKind: parsed.data.engineKind,
      modelId: parsed.data.modelId ?? null,
    };
    setAppSetting(sqlite, "default_runtime", next);
    updateAllWorkspacesDefaultEngine(sqlite, next.engineKind, next.modelId);
    return c.json(next);
  });

  // 品牌工作区
  app.get("/api/workspaces", (c) => {
    return c.json({ workspaces: listWorkspaces(sqlite) });
  });

  app.post("/api/workspaces", async (c) => {
    const parsed = createWorkspaceBodySchema.safeParse(await c.req.json());
    if (!parsed.success) return c.json({ error: parsed.error.message }, 400);
    const normalizedRoot =
      process.platform === "linux" ? windowsPathToWsl(parsed.data.rootDir) : parsed.data.rootDir;
    if (!existsSync(normalizedRoot)) {
      mkdirSync(normalizedRoot, { recursive: true });
    }
    const defaultRt = readDefaultRuntime();
    const workspace = createWorkspace(sqlite, {
      id: makeId("ws"),
      name: parsed.data.name,
      brandTag: parsed.data.brandTag,
      rootDir: normalizedRoot,
      extraMountDirs: parsed.data.extraMountDirs,
      defaultEngine: parsed.data.defaultEngine ?? defaultRt.engineKind,
      defaultModel: parsed.data.defaultModel ?? {
        provider: "openrouter",
        modelId:
          defaultRt.engineKind === "pi" && defaultRt.modelId
            ? defaultRt.modelId
            : PROVIDER_PRESETS.openrouter.defaultModel,
      },
    });
    const session = createSession(sqlite, {
      id: makeId("ses"),
      workspaceId: workspace.id,
      title: "默认对话",
      engineKind: workspace.defaultEngine,
    });
    return c.json({ workspace, defaultSession: session }, 201);
  });

  // 云端品牌空间与本机素材目录 1:1 绑定（单一空间真相源，切换品牌空间自动复用对应本机目录与对话）
  app.post("/api/workspaces/ensure-cloud", async (c) => {
    const parsed = z
      .object({
        cloudWorkspaceId: z.string().trim().min(1).max(120),
        name: z.string().trim().min(1).max(120),
        rootDir: z.string().trim().min(1).optional(),
        defaultEngine: engineKindSchema.optional(),
        defaultModel: modelConfigSchema.optional(),
      })
      .safeParse(await c.req.json());
    if (!parsed.success) return c.json({ error: parsed.error.message }, 400);

    const { cloudWorkspaceId, name, rootDir, defaultEngine, defaultModel } = parsed.data;
    const safeDirKey = cloudWorkspaceId.replace(/[^a-zA-Z0-9_-]/g, "_");
    const resolvedRoot = rootDir
      ? process.platform === "linux"
        ? windowsPathToWsl(rootDir)
        : rootDir
      : join(homedir(), "LumiWorkspaces", safeDirKey);

    let ws = getWorkspace(sqlite, cloudWorkspaceId);
    if (!ws) {
      if (!existsSync(resolvedRoot)) {
        mkdirSync(resolvedRoot, { recursive: true });
      }
      const defaultRt = readDefaultRuntime();
      ws = createWorkspace(sqlite, {
        id: cloudWorkspaceId,
        name,
        brandTag: "",
        rootDir: resolvedRoot,
        defaultEngine: defaultEngine ?? defaultRt.engineKind,
        defaultModel: defaultModel ?? {
          provider: "openrouter",
          modelId:
            defaultRt.engineKind === "pi" && defaultRt.modelId
              ? defaultRt.modelId
              : PROVIDER_PRESETS.openrouter.defaultModel,
        },
      });
    } else {
      const patch: { name?: string; rootDir?: string } = {};
      if (ws.name !== name) patch.name = name;
      if (rootDir && ws.rootDir !== resolvedRoot) {
        if (!existsSync(resolvedRoot)) {
          mkdirSync(resolvedRoot, { recursive: true });
        }
        patch.rootDir = resolvedRoot;
      }
      if (Object.keys(patch).length > 0) {
        ws = updateWorkspace(sqlite, cloudWorkspaceId, patch);
      }
    }

    let sessions = listSessions(sqlite, ws.id);
    if (sessions.length === 0) {
      const created = createSession(sqlite, {
        id: makeId("ses"),
        workspaceId: ws.id,
        title: "默认对话",
        engineKind: ws.defaultEngine,
      });
      sessions = [created];
    }

    return c.json({ workspace: ws, sessions });
  });

  app.patch("/api/workspaces/:id", async (c) => {
    const parsed = updateWorkspaceBodySchema.safeParse(await c.req.json());
    if (!parsed.success) return c.json({ error: parsed.error.message }, 400);
    try {
      const patch = { ...parsed.data };
      if (patch.rootDir) {
        const normalizedRoot =
          process.platform === "linux" ? windowsPathToWsl(patch.rootDir) : patch.rootDir;
        if (!existsSync(normalizedRoot)) {
          mkdirSync(normalizedRoot, { recursive: true });
        }
        patch.rootDir = normalizedRoot;
      }
      const updated = updateWorkspace(sqlite, c.req.param("id"), patch);
      return c.json({ workspace: updated });
    } catch (err) {
      return c.json({ error: (err as Error).message }, 404);
    }
  });

  const mediaScanCache = new Map<
    string,
    { at: number; rootsKey: string; items: ReturnType<typeof scanLocalMediaDir> }
  >();
  const MEDIA_SCAN_TTL_MS = 3_000;

  app.get("/api/workspaces/:id/media", (c) => {
    const ws = getWorkspace(sqlite, c.req.param("id"));
    if (!ws) return c.json({ error: "找不到工作区" }, 404);
    const forceRefresh = c.req.query("refresh") === "1";
    const roots = [ws.rootDir, ...ws.extraMountDirs];
    const rootsKey = roots.join("\0");
    const cached = mediaScanCache.get(ws.id);
    const now = Date.now();
    if (
      !forceRefresh &&
      cached &&
      cached.rootsKey === rootsKey &&
      now - cached.at < MEDIA_SCAN_TTL_MS
    ) {
      return c.json({ rootDir: ws.rootDir, items: cached.items });
    }
    const items = roots.flatMap((dir) => scanLocalMediaDir(dir, 200));
    mediaScanCache.set(ws.id, { at: now, rootsKey, items });
    return c.json({ rootDir: ws.rootDir, items });
  });

  // 本机视频/图片流式预览接口（严格路径白名单 + ETag 缓存 + HTTP Range 拖动播放）
  app.get("/api/workspaces/:id/media/file", (c) => {
    const ws = getWorkspace(sqlite, c.req.param("id"));
    if (!ws) return c.json({ error: "找不到工作区" }, 404);
    const reqPath = c.req.query("path");
    if (!reqPath) return c.json({ error: "缺少 path 参数" }, 400);
    const resolvedReqPath = resolve(ws.rootDir, reqPath);
    let safePath: string;
    try {
      safePath = assertPathWithinRoots(resolvedReqPath, [ws.rootDir, ...ws.extraMountDirs]);
    } catch {
      return c.json({ error: "无权访问该路径" }, 403);
    }
    if (!existsSync(safePath)) return c.json({ error: "文件不存在" }, 404);

    const st = statSync(safePath);
    const mime = MIME_BY_EXT[extname(safePath).toLowerCase()] ?? "application/octet-stream";
    const etag = `"${st.size}-${Math.floor(st.mtimeMs)}"`;
    const cacheHeaders = {
      etag,
      "cache-control": "private, max-age=300, must-revalidate",
    };
    const range = c.req.header("range");

    if (!range && c.req.header("if-none-match") === etag) {
      return new Response(null, { status: 304, headers: cacheHeaders });
    }

    if (range) {
      const match = /bytes=(\d+)-(\d*)/.exec(range);
      if (match) {
        const start = Number.parseInt(match[1] ?? "0", 10);
        const end = match[2] ? Math.min(Number.parseInt(match[2], 10), st.size - 1) : st.size - 1;
        if (start >= st.size || start > end) {
          return new Response(null, { status: 416 });
        }
        const nodeStream = createReadStream(safePath, { start, end });
        const webStream = Readable.toWeb(nodeStream) as ReadableStream;
        return new Response(webStream, {
          status: 206,
          headers: {
            ...cacheHeaders,
            "content-type": mime,
            "accept-ranges": "bytes",
            "content-length": String(end - start + 1),
            "content-range": `bytes ${start}-${end}/${st.size}`,
          },
        });
      }
    }

    const nodeStream = createReadStream(safePath);
    const webStream = Readable.toWeb(nodeStream) as ReadableStream;
    return new Response(webStream, {
      status: 200,
      headers: {
        ...cacheHeaders,
        "content-type": mime,
        "accept-ranges": "bytes",
        "content-length": String(st.size),
      },
    });
  });

  // 保存本地封面图片到工作区 .lumi/covers/（签字前零上传 OSS，本地即时预览）
  app.post("/api/workspaces/:id/media/local-cover", async (c) => {
    const ws = getWorkspace(sqlite, c.req.param("id"));
    if (!ws) return c.json({ error: "找不到工作区" }, 404);
    const form = await c.req.formData().catch(() => null);
    const file = form?.get("file");
    if (!file || typeof file === "string") {
      return c.json({ error: "请上传封面图片文件" }, 400);
    }
    const rawName = basename(file.name || "cover.jpg").replace(/[^a-zA-Z0-9._-]/g, "_");
    const ext = extname(rawName).toLowerCase();
    const allowedImgExts = new Set([".jpg", ".jpeg", ".png", ".webp", ".gif"]);
    const finalExt = allowedImgExts.has(ext) ? ext : ".jpg";
    const coverDir = join(ws.rootDir, ".lumi", "covers");
    mkdirSync(coverDir, { recursive: true });
    const fileName = `cover_${Date.now()}_${randomBytes(4).toString("hex")}${finalExt}`;
    const targetPath = join(coverDir, fileName);
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (bytes.byteLength === 0 || bytes.byteLength > 20 * 1024 * 1024) {
      return c.json({ error: "封面图片大小需在 20MB 以内" }, 400);
    }
    writeFileSync(targetPath, bytes);
    return c.json({ localPath: targetPath, name: fileName, bytes: bytes.byteLength }, 201);
  });

  const classifyAttachmentKind = (
    filePath: string,
    isDirectory: boolean,
  ): "directory" | "image" | "video" | "audio" | "subtitle" | "file" => {
    if (isDirectory) return "directory";
    const ext = extname(filePath).toLowerCase();
    if ([".png", ".jpg", ".jpeg", ".webp", ".gif", ".heic", ".bmp", ".svg"].includes(ext)) {
      return "image";
    }
    if ([".mp4", ".mov", ".mkv", ".webm", ".m4v", ".avi"].includes(ext)) return "video";
    if ([".mp3", ".wav", ".m4a", ".aac", ".flac", ".ogg"].includes(ext)) return "audio";
    if ([".srt", ".vtt", ".ass"].includes(ext)) return "subtitle";
    return "file";
  };

  const toAttachmentRelative = (rootDir: string, fullPath: string): string => {
    const rel = relative(rootDir, fullPath);
    if (rel && !rel.startsWith("..") && !rel.startsWith("/") && !/^[a-zA-Z]:/.test(rel)) {
      return rel.replace(/\\/g, "/");
    }
    return fullPath;
  };

  // 粘贴/上传任意本地附件（如剪贴板截图或无磁盘路径文件）落盘到工作区 .lumi/attachments/
  app.post("/api/workspaces/:id/attachments/upload", async (c) => {
    const ws = getWorkspace(sqlite, c.req.param("id"));
    if (!ws) return c.json({ error: "找不到工作区" }, 404);
    const form = await c.req.formData().catch(() => null);
    const file = form?.get("file");
    if (!file || typeof file === "string") {
      return c.json({ error: "缺少附件文件" }, 400);
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (bytes.byteLength === 0) {
      return c.json({ error: "空文件无法附加" }, 400);
    }
    if (bytes.byteLength > 200 * 1024 * 1024) {
      return c.json({ error: "单个粘贴文件超过 200MB，请直接拖拽本地文件" }, 413);
    }
    const rawName = (file.name || "attachment").trim();
    const mimeExtMap: Record<string, string> = {
      "image/png": ".png",
      "image/jpeg": ".jpg",
      "image/webp": ".webp",
      "image/gif": ".gif",
      "video/mp4": ".mp4",
      "application/pdf": ".pdf",
      "text/plain": ".txt",
    };
    const safeBase =
      Array.from(basename(rawName))
        .map((ch) => (ch.charCodeAt(0) < 32 || /[<>:"/\\|?*]/.test(ch) ? "_" : ch))
        .join("") || "pasted";
    const existingExt = extname(safeBase);
    const inferredExt = existingExt || mimeExtMap[file.type] || "";
    const finalName = existingExt
      ? safeBase
      : `${safeBase === "image" ? `screenshot_${Date.now()}` : safeBase}${inferredExt}`;
    const attachDir = join(ws.rootDir, ".lumi", "attachments");
    mkdirSync(attachDir, { recursive: true });
    const storedName = `${Date.now()}_${randomBytes(3).toString("hex")}_${finalName}`;
    const targetPath = join(attachDir, storedName);
    writeFileSync(targetPath, bytes);
    const kind = classifyAttachmentKind(targetPath, false);
    return c.json(
      {
        attachment: {
          path: targetPath,
          relativePath: toAttachmentRelative(ws.rootDir, targetPath),
          name: finalName,
          kind,
          isDirectory: false,
          sizeBytes: bytes.byteLength,
        },
      },
      201,
    );
  });

  // 附加任意本机文件或文件夹（拖拽或系统文件选择框选入）：零复制，如在工作区外自动授权目录
  app.post("/api/workspaces/:id/attachments/attach-paths", async (c) => {
    const ws = getWorkspace(sqlite, c.req.param("id"));
    if (!ws) return c.json({ error: "找不到工作区" }, 404);
    const parsed = z
      .object({ paths: z.array(z.string().trim().min(1)).min(1).max(100) })
      .safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "请选择有效的文件或文件夹路径" }, 400);

    const existingRoots = [ws.rootDir, ...ws.extraMountDirs];
    const nextExtraMounts = new Set(ws.extraMountDirs);
    let mountsChanged = false;
    const attachments: Array<{
      path: string;
      relativePath: string;
      name: string;
      kind: "directory" | "image" | "video" | "audio" | "subtitle" | "file";
      isDirectory: boolean;
      sizeBytes: number;
    }> = [];

    for (const rawPath of parsed.data.paths) {
      const normalizedPath = process.platform === "linux" ? windowsPathToWsl(rawPath) : rawPath;
      const absPath = resolve(normalizedPath);
      if (!existsSync(absPath)) continue;
      let st: ReturnType<typeof statSync>;
      try {
        st = statSync(absPath);
      } catch {
        continue;
      }
      const isDir = st.isDirectory();
      const mountCandidate = isDir ? absPath : dirname(absPath);
      let withinExisting = false;
      try {
        assertPathWithinRoots(absPath, existingRoots);
        withinExisting = true;
      } catch {
        withinExisting = false;
      }
      if (!withinExisting && !nextExtraMounts.has(mountCandidate)) {
        nextExtraMounts.add(mountCandidate);
        existingRoots.push(mountCandidate);
        mountsChanged = true;
      }
      attachments.push({
        path: absPath,
        relativePath: toAttachmentRelative(ws.rootDir, absPath),
        name: basename(absPath) || absPath,
        kind: classifyAttachmentKind(absPath, isDir),
        isDirectory: isDir,
        sizeBytes: isDir ? 0 : st.size,
      });
    }

    let updatedWs = ws;
    if (mountsChanged) {
      updatedWs = updateWorkspace(sqlite, ws.id, {
        extraMountDirs: [...nextExtraMounts],
      });
    }

    return c.json({ attachments, workspace: updatedWs });
  });

  // 品牌知识库 CRUD
  app.get("/api/workspaces/:id/knowledge", (c) => {
    return c.json({ docs: listKnowledgeDocs(sqlite, c.req.param("id")) });
  });

  app.post("/api/workspaces/:id/knowledge", async (c) => {
    const ws = getWorkspace(sqlite, c.req.param("id"));
    if (!ws) return c.json({ error: "找不到工作区" }, 404);
    const parsed = createKnowledgeBodySchema.safeParse(await c.req.json());
    if (!parsed.success) return c.json({ error: parsed.error.message }, 400);
    const doc = createKnowledgeDoc(sqlite, {
      id: makeId("kno"),
      workspaceId: ws.id,
      category: parsed.data.category,
      title: parsed.data.title,
      content: parsed.data.content,
    });
    return c.json({ doc }, 201);
  });

  app.patch("/api/knowledge/:id", async (c) => {
    const parsed = updateKnowledgeBodySchema.safeParse(await c.req.json());
    if (!parsed.success) return c.json({ error: parsed.error.message }, 400);
    try {
      const doc = updateKnowledgeDoc(sqlite, c.req.param("id"), parsed.data);
      return c.json({ doc });
    } catch (err) {
      return c.json({ error: (err as Error).message }, 404);
    }
  });

  app.delete("/api/knowledge/:id", (c) => {
    const deleted = deleteKnowledgeDoc(sqlite, c.req.param("id"));
    return c.json({ ok: deleted });
  });

  // 本地自动化定时任务 CRUD + 手动触发
  app.get("/api/workspaces/:id/tasks", (c) => {
    return c.json({ tasks: listScheduledTasks(sqlite, c.req.param("id")) });
  });

  app.post("/api/workspaces/:id/tasks", async (c) => {
    const ws = getWorkspace(sqlite, c.req.param("id"));
    if (!ws) return c.json({ error: "找不到工作区" }, 404);
    const parsed = createTaskBodySchema.safeParse(await c.req.json());
    if (!parsed.success) return c.json({ error: parsed.error.message }, 400);
    const task = createScheduledTask(sqlite, {
      id: makeId("tsk"),
      workspaceId: ws.id,
      name: parsed.data.name,
      prompt: parsed.data.prompt,
      intervalMinutes: parsed.data.intervalMinutes,
      enabled: parsed.data.enabled,
    });
    return c.json({ task }, 201);
  });

  app.patch("/api/tasks/:id", async (c) => {
    const parsed = updateTaskBodySchema.safeParse(await c.req.json());
    if (!parsed.success) return c.json({ error: parsed.error.message }, 400);
    try {
      const task = updateScheduledTask(sqlite, c.req.param("id"), parsed.data);
      return c.json({ task });
    } catch (err) {
      return c.json({ error: (err as Error).message }, 404);
    }
  });

  app.delete("/api/tasks/:id", (c) => {
    return c.json({ ok: deleteScheduledTask(sqlite, c.req.param("id")) });
  });

  app.post("/api/tasks/:id/run", (c) => {
    try {
      const res = taskScheduler.triggerTask(c.req.param("id"));
      return c.json(res, 202);
    } catch (err) {
      return c.json({ error: (err as Error).message }, 409);
    }
  });

  // ── 完整本地定时任务接口（100% SQLite + 本机调度器，不走云端） ──
  const localScheduleSchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("once"), runAt: z.string().min(1), label: z.string().optional() }),
    z.object({
      kind: z.literal("interval"),
      everySec: z.number().int().min(60),
      label: z.string().optional(),
    }),
    z.object({
      kind: z.literal("cron"),
      expr: z.string().min(1),
      timezone: z.string().optional(),
      label: z.string().optional(),
    }),
  ]);

  app.post("/api/local-tasks/preview-schedule", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      schedule?: LocalTaskSchedule | null;
      scheduleText?: string | null;
      timezone?: string;
      count?: number;
    };
    const resolved = resolveScheduleInput(body);
    if (!resolved) {
      return c.json({ schedule: null, label: null, nextRuns: [] });
    }
    const count = Math.min(Math.max(Number(body.count ?? 5), 1), 10);
    const nextRuns = computeNextRunTimestamps(resolved, Date.now(), count).map((ms) =>
      new Date(ms).toISOString(),
    );
    return c.json({
      schedule: resolved,
      label: resolved.label ?? formatLocalScheduleLabel(resolved),
      nextRuns,
    });
  });

  app.get("/api/workspaces/:id/local-tasks", (c) => {
    const wsId = c.req.param("id");
    const statusFilter = c.req.query("status");
    let rows = listLocalTasks(sqlite, wsId);
    if (statusFilter) {
      rows = rows.filter((r) => r.status === statusFilter);
    }
    return c.json({
      items: rows.map((r) => toTaskItemDto(r, taskScheduler.isRunning(r.id))),
    });
  });

  app.post("/api/workspaces/:id/local-tasks", async (c) => {
    const ws = getWorkspace(sqlite, c.req.param("id"));
    if (!ws) return c.json({ error: "找不到本地工作区" }, 404);
    const raw = (await c.req.json().catch(() => ({}))) as {
      title?: string;
      prompt?: string;
      spec?: { kind?: string; prompt?: string };
      schedule?: LocalTaskSchedule | null;
      scheduleText?: string | null;
      timezone?: string;
      sessionMode?: "isolated" | "shared";
      overlapPolicy?: "skip" | "allow";
      deliveryPolicy?: Record<string, unknown>;
      engineKind?: EngineKind | null;
      modelId?: string | null;
      autoWake?: boolean;
    };

    const prompt = (raw.spec?.prompt ?? raw.prompt ?? "").trim();
    if (!prompt) {
      return c.json({ error: "任务内容不能为空" }, 400);
    }
    const title = (raw.title?.trim() || prompt.replace(/\s+/g, " ").slice(0, 36)).trim();
    let schedule: LocalTaskSchedule | null = null;
    if (raw.schedule) {
      const checked = localScheduleSchema.safeParse(raw.schedule);
      if (!checked.success) return c.json({ error: "定时规则格式不正确" }, 400);
      schedule = resolveScheduleInput({ schedule: checked.data, timezone: raw.timezone });
    } else if (raw.scheduleText?.trim()) {
      schedule = resolveScheduleInput({ scheduleText: raw.scheduleText, timezone: raw.timezone });
    }

    const parsedTaskEngine = raw.engineKind ? engineKindSchema.safeParse(raw.engineKind) : null;
    const taskEngineKind = parsedTaskEngine?.success ? parsedTaskEngine.data : null;
    const taskModelId =
      typeof raw.modelId === "string" && raw.modelId.trim() ? raw.modelId.trim() : null;

    const now = Date.now();
    const nextRunAt = schedule ? (computeNextRunTimestamps(schedule, now, 1)[0] ?? null) : null;
    const created = createLocalTask(sqlite, {
      id: makeId("tsk"),
      workspaceId: ws.id,
      name: title,
      prompt,
      intervalMinutes: deriveIntervalMinutes(schedule),
      enabled: true,
      status: "pending",
      scheduleJson: schedule ? JSON.stringify(schedule) : null,
      sessionMode:
        raw.sessionMode === "shared" || raw.sessionMode === ("thread" as string)
          ? "shared"
          : "isolated",
      overlapPolicy:
        raw.overlapPolicy === "allow" || raw.overlapPolicy === ("queue" as string)
          ? "allow"
          : "skip",
      deliveryPolicyJson: raw.deliveryPolicy ? JSON.stringify(raw.deliveryPolicy) : null,
      engineKind: taskEngineKind,
      modelId: taskModelId,
      nextRunAt,
    });

    if (raw.autoWake || !schedule) {
      const trig = taskScheduler.triggerTaskDetailed(created.id, "manual");
      if (trig.task) {
        return c.json(toTaskItemDto(trig.task, taskScheduler.isRunning(trig.task.id)), 201);
      }
    }

    return c.json(toTaskItemDto(created, taskScheduler.isRunning(created.id)), 201);
  });

  app.get("/api/local-tasks/:id", (c) => {
    const rec = getLocalTask(sqlite, c.req.param("id"));
    if (!rec) return c.json({ error: "找不到定时任务" }, 404);
    return c.json(toTaskItemDto(rec, taskScheduler.isRunning(rec.id)));
  });

  app.patch("/api/local-tasks/:id", async (c) => {
    const rec = getLocalTask(sqlite, c.req.param("id"));
    if (!rec) return c.json({ error: "找不到定时任务" }, 404);
    const raw = (await c.req.json().catch(() => ({}))) as {
      title?: string;
      prompt?: string;
      spec?: { kind?: string; prompt?: string };
      schedule?: LocalTaskSchedule | null;
      scheduleText?: string | null;
      timezone?: string;
      sessionMode?: "isolated" | "shared";
      overlapPolicy?: "skip" | "allow";
      deliveryPolicy?: Record<string, unknown>;
      engineKind?: EngineKind | null;
      modelId?: string | null;
    };

    const nextPrompt = (raw.spec?.prompt ?? raw.prompt ?? rec.prompt).trim();
    const nextTitle = (raw.title?.trim() || rec.name).trim();
    let scheduleJson = rec.scheduleJson;
    let intervalMinutes = rec.intervalMinutes;
    let nextRunAt = rec.nextRunAt;

    if (raw.schedule !== undefined || raw.scheduleText !== undefined) {
      let schedule: LocalTaskSchedule | null = null;
      if (raw.schedule) {
        const checked = localScheduleSchema.safeParse(raw.schedule);
        if (!checked.success) return c.json({ error: "定时规则格式不正确" }, 400);
        schedule = resolveScheduleInput({ schedule: checked.data, timezone: raw.timezone });
      } else if (raw.scheduleText?.trim()) {
        schedule = resolveScheduleInput({ scheduleText: raw.scheduleText, timezone: raw.timezone });
      }
      scheduleJson = schedule ? JSON.stringify(schedule) : null;
      intervalMinutes = deriveIntervalMinutes(schedule);
      nextRunAt =
        rec.enabled && schedule
          ? (computeNextRunTimestamps(schedule, Date.now(), 1)[0] ?? null)
          : null;
    }

    const updated = updateLocalTask(sqlite, rec.id, {
      name: nextTitle,
      prompt: nextPrompt,
      scheduleJson,
      intervalMinutes,
      sessionMode:
        raw.sessionMode !== undefined
          ? raw.sessionMode === "shared" || raw.sessionMode === ("thread" as string)
            ? "shared"
            : "isolated"
          : rec.sessionMode,
      overlapPolicy:
        raw.overlapPolicy !== undefined
          ? raw.overlapPolicy === "allow" || raw.overlapPolicy === ("queue" as string)
            ? "allow"
            : "skip"
          : rec.overlapPolicy,
      deliveryPolicyJson:
        raw.deliveryPolicy !== undefined
          ? JSON.stringify(raw.deliveryPolicy)
          : rec.deliveryPolicyJson,
      engineKind:
        raw.engineKind !== undefined
          ? raw.engineKind && engineKindSchema.safeParse(raw.engineKind).success
            ? raw.engineKind
            : null
          : rec.engineKind,
      modelId:
        raw.modelId !== undefined
          ? typeof raw.modelId === "string" && raw.modelId.trim()
            ? raw.modelId.trim()
            : null
          : rec.modelId,
      nextRunAt,
    });
    return c.json(toTaskItemDto(updated, taskScheduler.isRunning(updated.id)));
  });

  app.post("/api/local-tasks/:id/pause", (c) => {
    const rec = getLocalTask(sqlite, c.req.param("id"));
    if (!rec) return c.json({ error: "找不到定时任务" }, 404);
    const updated = updateLocalTask(sqlite, rec.id, {
      enabled: false,
      status: "paused",
      nextRunAt: null,
    });
    return c.json(toTaskItemDto(updated, taskScheduler.isRunning(updated.id)));
  });

  app.post("/api/local-tasks/:id/resume", (c) => {
    const rec = getLocalTask(sqlite, c.req.param("id"));
    if (!rec) return c.json({ error: "找不到定时任务" }, 404);
    const schedule = parseStoredSchedule(rec);
    const nextRunAt = schedule
      ? (computeNextRunTimestamps(schedule, Date.now(), 1)[0] ?? null)
      : null;
    const updated = updateLocalTask(sqlite, rec.id, {
      enabled: true,
      status: "pending",
      lastError: null,
      nextRunAt,
    });
    return c.json(toTaskItemDto(updated, taskScheduler.isRunning(updated.id)));
  });

  app.post("/api/local-tasks/:id/run-now", (c) => {
    const res = taskScheduler.triggerTaskDetailed(c.req.param("id"), "manual");
    if (res.reason === "not_found") return c.json({ error: "找不到定时任务" }, 404);
    return c.json({
      executed: res.executed,
      reason: res.reason,
      task: res.task ? toTaskItemDto(res.task, taskScheduler.isRunning(res.task.id)) : null,
      run: res.run ? toTaskRunItemDto(res.run) : null,
    });
  });

  app.post("/api/local-tasks/:id/wake", (c) => {
    const res = taskScheduler.triggerTaskDetailed(c.req.param("id"), "manual");
    if (res.reason === "not_found") return c.json({ error: "找不到定时任务" }, 404);
    return c.json({
      executed: res.executed,
      reason: res.reason,
      task: res.task ? toTaskItemDto(res.task, taskScheduler.isRunning(res.task.id)) : null,
      run: res.run ? toTaskRunItemDto(res.run) : null,
    });
  });

  app.post("/api/local-tasks/:id/cancel", async (c) => {
    const rec = getLocalTask(sqlite, c.req.param("id"));
    if (!rec) return c.json({ error: "找不到定时任务" }, 404);
    await taskScheduler.cancelRunningTask(rec.id);
    const updated = updateLocalTask(sqlite, rec.id, {
      enabled: false,
      status: "canceled",
      nextRunAt: null,
      finishedAt: Date.now(),
    });
    return c.json(toTaskItemDto(updated, false));
  });

  app.delete("/api/local-tasks/:id", async (c) => {
    await taskScheduler.cancelRunningTask(c.req.param("id"));
    return c.json({ ok: deleteLocalTask(sqlite, c.req.param("id")) });
  });

  app.get("/api/local-tasks/:id/runs", (c) => {
    const limit = Number(c.req.query("limit") ?? 50);
    const runs = listLocalTaskRuns(sqlite, c.req.param("id"), Number.isFinite(limit) ? limit : 50);
    return c.json({ items: runs.map((r) => toTaskRunItemDto(r, sqlite)) });
  });

  app.post("/api/local-task-runs/:runId/retry", (c) => {
    const res = taskScheduler.retryTaskRun(c.req.param("runId"));
    if (res.reason === "not_found") return c.json({ error: "找不到运行记录" }, 404);
    return c.json({
      executed: res.executed,
      reason: res.reason,
      task: res.task ? toTaskItemDto(res.task, taskScheduler.isRunning(res.task.id)) : null,
      run: res.run ? toTaskRunItemDto(res.run, sqlite) : null,
    });
  });

  // 本地站内通知（定时任务完成/失败/待签核提醒）
  app.get("/api/workspaces/:id/local-notifications", (c) => {
    const limit = Math.min(Math.max(Number(c.req.query("limit") ?? 40) || 40, 1), 100);
    const items = listLocalNotifications(sqlite, c.req.param("id"), limit).map((n) => ({
      id: n.id,
      tenantId: "local",
      workspaceId: n.workspaceId,
      taskId: n.taskId,
      conversationId: n.sessionId,
      level: n.level,
      title: n.title,
      body: n.body,
      readAt: n.readAt ? new Date(n.readAt).toISOString() : null,
      createdAt: new Date(n.createdAt).toISOString(),
    }));
    const unreadCount = items.filter((i) => !i.readAt).length;
    return c.json({ items, unreadCount });
  });

  app.post("/api/local-notifications/:id/read", (c) => {
    const ok = markLocalNotificationRead(sqlite, c.req.param("id"));
    return c.json({ ok });
  });

  app.post("/api/workspaces/:id/local-notifications/read-all", (c) => {
    const updated = markAllLocalNotificationsRead(sqlite, c.req.param("id"));
    return c.json({ ok: true, updated });
  });

  // 会话与消息
  app.get("/api/workspaces/:id/sessions", (c) => {
    return c.json({ sessions: listSessions(sqlite, c.req.param("id")) });
  });

  app.post("/api/workspaces/:id/sessions", async (c) => {
    const ws = getWorkspace(sqlite, c.req.param("id"));
    if (!ws) return c.json({ error: "找不到工作区" }, 404);
    const parsed = createSessionBodySchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return c.json({ error: parsed.error.message }, 400);
    const defaultRt = readDefaultRuntime();
    const session = createSession(sqlite, {
      id: makeId("ses"),
      workspaceId: ws.id,
      title: parsed.data.title,
      engineKind: parsed.data.engineKind ?? defaultRt.engineKind ?? ws.defaultEngine,
      parentSessionId: parsed.data.parentSessionId,
    });
    return c.json({ session }, 201);
  });

  app.patch("/api/sessions/:id", async (c) => {
    const sessionId = c.req.param("id");
    const existing = getSession(sqlite, sessionId);
    if (!existing) return c.json({ error: "找不到会话" }, 404);
    const parsed = z
      .object({
        title: z.string().trim().min(1).max(120).optional(),
        pinned: z.boolean().optional(),
      })
      .safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "会话参数格式有误（标题需 1–120 字）" }, 400);
    const updated = updateSession(sqlite, sessionId, {
      ...(parsed.data.title !== undefined ? { title: parsed.data.title } : {}),
      ...(parsed.data.pinned !== undefined
        ? { pinnedAt: parsed.data.pinned ? Date.now() : null }
        : {}),
    });
    return c.json({ session: updated });
  });

  app.delete("/api/sessions/:id", (c) => {
    const sessionId = c.req.param("id");
    const existing = getSession(sqlite, sessionId);
    if (!existing) return c.json({ error: "找不到会话" }, 404);
    if (runManager.getActiveRunIdForSession(sessionId)) {
      return c.json({ error: "当前对话正在运行中，请先停止后再删除" }, 409);
    }
    const ok = deleteSession(sqlite, sessionId);
    return c.json({ ok });
  });

  app.get("/api/sessions/:id/messages", (c) => {
    return c.json({ messages: listMessages(sqlite, c.req.param("id")) });
  });

  const PI_CATALOG_STATE = {
    engineKind: "pi" as const,
    supportsSteer: true,
    currentModel: "deepseek/deepseek-v4.1-flash-1214",
    models: [
      { value: "deepseek/deepseek-v4.1-flash-1214", name: "DeepSeek 4.1 Flash" },
      { value: "deepseek/deepseek-v3.2", name: "DeepSeek V3.2" },
      { value: "qwen/qwen3-235b-a22b", name: "Qwen 3" },
    ],
    currentEffort: null,
    efforts: [],
    contextUsedTokens: 0,
    contextWindowTokens: 160_000,
    contextPercent: 0,
  };

  const EXTERNAL_ENGINE_KINDS: ReadonlyArray<Exclude<EngineKind, "pi">> = [
    "acp-claude",
    "acp-codex",
    "acp-antigravity",
    "acp-gemini",
  ];
  const CATALOG_STALE_MS = 24 * 60 * 60 * 1000;

  // 后台低优先级预热所有已安装且无新鲜缓存的外部运行时模型目录（绝不阻塞启动或创建业务会话）
  const warmupRuntimeCatalogs = async () => {
    try {
      const detected = await detectInstalledCliEngines();
      const now = Date.now();
      for (const cli of detected) {
        if (!cli.available) continue;
        const cached = getCachedEngineCatalog(cli.kind);
        if (cached && now - cached.updatedAt < CATALOG_STALE_MS) continue;
        const engine = engines.get(cli.kind);
        if (engine?.probeModelCatalog) {
          await engine.probeModelCatalog({ refresh: true }).catch(() => null);
        }
      }
    } catch {
      // 预热失败静默忽略，不影响主服务
    }
  };

  // 全局运行时模型目录（持久化缓存秒回 + 按需强刷 + 未命中引擎后台静默预热）
  app.get("/api/runtimes/catalog", async (c) => {
    const forceRefresh = c.req.query("refresh") === "1";
    const reqEngineRaw = c.req.query("engineKind");
    const parsedEngine = reqEngineRaw ? engineKindSchema.safeParse(reqEngineRaw) : null;
    const targetKind = parsedEngine?.success ? parsedEngine.data : null;

    if (targetKind === "pi") {
      return c.json({ catalogs: { pi: PI_CATALOG_STATE }, warming: [] });
    }

    const detected = await detectInstalledCliEngines({ refresh: forceRefresh });
    const availMap = new Map(detected.map((d) => [d.kind, d.available]));

    if (targetKind) {
      const engine = engines.get(targetKind);
      if (!availMap.get(targetKind) || !engine?.probeModelCatalog) {
        return c.json({ catalogs: {}, warming: [] });
      }
      const state = await engine.probeModelCatalog({ refresh: forceRefresh }).catch(() => null);
      return c.json({
        catalogs: state ? { [targetKind]: state } : {},
        warming: [],
      });
    }

    const catalogs: Partial<Record<EngineKind, unknown>> = { pi: PI_CATALOG_STATE };
    const warming: EngineKind[] = [];

    if (forceRefresh) {
      await Promise.all(
        EXTERNAL_ENGINE_KINDS.map(async (kind) => {
          if (!availMap.get(kind)) return;
          const engine = engines.get(kind);
          const state = await engine?.probeModelCatalog?.({ refresh: true }).catch(() => null);
          if (state) catalogs[kind] = state;
        }),
      );
      return c.json({ catalogs, warming });
    }

    for (const kind of EXTERNAL_ENGINE_KINDS) {
      if (!availMap.get(kind)) continue;
      const cached = getCachedEngineCatalog(kind);
      if (cached) {
        catalogs[kind] = catalogToRuntimeState(cached);
        if (Date.now() - cached.updatedAt > CATALOG_STALE_MS) {
          const engine = engines.get(kind);
          void engine?.probeModelCatalog?.({ refresh: true }).catch(() => null);
        }
      } else {
        warming.push(kind);
        const engine = engines.get(kind);
        void engine?.probeModelCatalog?.({ refresh: true }).catch(() => null);
      }
    }

    return c.json({ catalogs, warming });
  });

  // 查询 / 动态切换当前会话运行时的真实模型、思考强度（effort）与上下文占用百分比
  app.get("/api/sessions/:id/runtime-state", async (c) => {
    const sessionId = c.req.param("id");
    const session = getSession(sqlite, sessionId);
    if (!session) return c.json({ error: "找不到会话" }, 404);
    const workspace = getWorkspace(sqlite, session.workspaceId);
    if (!workspace) return c.json({ error: "找不到工作区" }, 404);

    const reqEngineRaw = c.req.query("engineKind");
    const parsedEngine = reqEngineRaw ? engineKindSchema.safeParse(reqEngineRaw) : null;
    const engineKind: EngineKind = parsedEngine?.success
      ? parsedEngine.data
      : (session.engineKind ?? workspace.defaultEngine);

    if (engineKind === "pi") {
      return c.json({
        ...PI_CATALOG_STATE,
        currentModel: workspace.defaultModel.modelId,
        contextWindowTokens: workspace.defaultModel.contextWindow ?? 160_000,
      });
    }

    const engine = engines.get(engineKind);
    if (!engine?.getSessionRuntimeState) {
      return c.json({
        engineKind,
        supportsSteer: false,
        currentModel: null,
        models: [],
        currentEffort: null,
        efforts: [],
        contextUsedTokens: 0,
        contextWindowTokens: 0,
        contextPercent: 0,
      });
    }

    try {
      // 查模型与会话配置绝不拉云端 MCP、绝不冷启重型子进程（等真正 runTurn 时再挂载 MCP 并创建会话）
      const state = await engine.getSessionRuntimeState(sessionId, workspace.rootDir, {
        externalSessionId: session.engineKind === engineKind ? session.externalSessionId : null,
      });
      return c.json(state);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 502);
    }
  });

  app.patch("/api/sessions/:id/runtime-state", async (c) => {
    const sessionId = c.req.param("id");
    const session = getSession(sqlite, sessionId);
    if (!session) return c.json({ error: "找不到会话" }, 404);
    const workspace = getWorkspace(sqlite, session.workspaceId);
    if (!workspace) return c.json({ error: "找不到工作区" }, 404);

    const parsed = z
      .object({
        engineKind: engineKindSchema,
        model: z.string().trim().min(1).optional(),
        effort: z.string().trim().min(1).optional(),
      })
      .safeParse(await c.req.json());
    if (!parsed.success) return c.json({ error: parsed.error.message }, 400);

    const engine = engines.get(parsed.data.engineKind);
    if (!engine?.setSessionConfig) {
      return c.json({ error: "当前运行时不支持动态配置" }, 400);
    }

    try {
      const state = await engine.setSessionConfig(
        sessionId,
        workspace.rootDir,
        {
          model: parsed.data.model,
          effort: parsed.data.effort,
        },
        {
          externalSessionId:
            session.engineKind === parsed.data.engineKind ? session.externalSessionId : null,
        },
      );
      return c.json(state);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 502);
    }
  });

  // 回合执行 + SSE + 运行中 steer
  app.post("/api/sessions/:id/turns", async (c) => {
    const parsed = startTurnBodySchema.safeParse(await c.req.json());
    if (!parsed.success) return c.json({ error: parsed.error.message }, 400);
    try {
      const { runId } = runManager.startTurn({
        sessionId: c.req.param("id"),
        prompt: parsed.data.prompt,
        engineOverride: parsed.data.engineKind,
        modelOverride: parsed.data.model,
        executionTarget: parsed.data.executionTarget,
        wslDistro: parsed.data.wslDistro,
      });
      return c.json({ runId }, 202);
    } catch (err) {
      return c.json({ error: (err as Error).message }, 404);
    }
  });

  app.post("/api/runs/:id/steer", async (c) => {
    const parsed = z.object({ text: z.string().trim().min(1) }).safeParse(await c.req.json());
    if (!parsed.success) return c.json({ error: "请输入调整内容" }, 400);
    const ok = await runManager.steer(c.req.param("id"), parsed.data.text);
    if (!ok) return c.json({ error: "当前回合不在运行或所选助手暂不支持中途插话" }, 409);
    return c.json({ ok: true });
  });

  app.post("/api/runs/:id/cancel", async (c) => {
    const ok = await runManager.cancel(c.req.param("id"));
    return c.json({ ok });
  });

  app.get("/api/runs/:id/events", (c) => {
    const runId = c.req.param("id");
    const run = getRun(sqlite, runId);
    if (!run) return c.json({ error: "找不到回合" }, 404);

    const lastIdRaw = c.req.header("last-event-id") ?? c.req.query("afterSeq") ?? "0";
    const afterSeq = Number.parseInt(lastIdRaw, 10) || 0;

    return streamSSE(c, async (stream) => {
      let cursor = afterSeq;
      let closed = false;

      const sendEvent = async (seq: number, type: string, payload: unknown) => {
        if (closed || seq <= cursor) return;
        cursor = seq;
        await stream.writeSSE({
          id: String(seq),
          event: type,
          data: JSON.stringify(payload),
        });
      };

      const backlog = listRunEvents(sqlite, runId, cursor);
      for (const item of backlog) {
        await sendEvent(item.seq, item.event.type, item.event);
        if (item.event.type === "run_done") return;
      }

      const latestRun = getRun(sqlite, runId);
      if (latestRun && latestRun.status !== "running") return;

      await new Promise<void>((resolveDone) => {
        const unsubscribe = runManager.subscribe(runId, (stored) => {
          void sendEvent(stored.seq, stored.event.type, stored.event).then(() => {
            if (stored.event.type === "run_done") {
              unsubscribe();
              resolveDone();
            }
          });
        });

        stream.onAbort(() => {
          closed = true;
          unsubscribe();
          resolveDone();
        });
      });
    });
  });

  // 签核卡管理（人签 + 执行，绝不自动重试）
  app.get("/api/approvals", (c) => {
    const wsId = c.req.query("workspaceId");
    return c.json({ approvals: listApprovals(sqlite, wsId || undefined) });
  });

  app.get("/api/approvals/:id", async (c) => {
    const id = c.req.param("id");
    const card = getApproval(sqlite, id);
    if (!card) return c.json({ error: "找不到签核卡" }, 404);
    const shouldRefresh = c.req.query("refresh") !== "0";
    const existingRes =
      card.result && typeof card.result === "object"
        ? (card.result as { cloudApprovalId?: unknown; targets?: unknown; summary?: unknown })
        : null;
    const cloudId =
      typeof existingRes?.cloudApprovalId === "string" ? existingRes.cloudApprovalId : null;

    if (shouldRefresh && cloudId && lumiCloud.isSignedIn()) {
      const res = await lumiCloud.proxyRequest({
        method: "GET",
        apiPath: `approvals/${encodeURIComponent(cloudId)}`,
        queryString: "?refresh=1",
      });
      if (res.status >= 200 && res.status < 300) {
        try {
          const cloudRec = JSON.parse(new TextDecoder("utf-8").decode(res.body)) as {
            id?: string;
            status?: string;
            version?: number;
            result?: { targets?: unknown[]; summary?: string } | null;
          };
          const mergedResult = {
            ...(existingRes ?? {}),
            cloudApprovalId: cloudRec.id ?? cloudId,
            cloudStatus: cloudRec.status,
            cloudVersion: cloudRec.version,
            targets: cloudRec.result?.targets ?? existingRes?.targets ?? [],
            summary: cloudRec.result?.summary ?? existingRes?.summary,
          };
          const nextStatus =
            cloudRec.status === "failed"
              ? ("failed" as const)
              : cloudRec.status === "succeeded"
                ? ("succeeded" as const)
                : card.status;
          const updated = patchApprovalRecord(sqlite, {
            id: card.id,
            result: mergedResult,
            status: nextStatus,
          });
          return c.json({ approval: updated });
        } catch {
          // 刷新解析失败时返回本地已有状态
        }
      }
    }
    return c.json({ approval: card });
  });

  app.patch("/api/approvals/:id", async (c) => {
    const id = c.req.param("id");
    const existing = getApproval(sqlite, id);
    if (!existing) return c.json({ error: "找不到签核卡" }, 404);
    const parsed = approvalPatchBodySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.message }, 400);

    const prev = (existing.frozenPayload ?? {}) as Record<string, unknown>;
    const patch = parsed.data.payload;
    const nextPayload: Record<string, unknown> = {
      ...prev,
      ...(patch.title !== undefined ? { title: patch.title } : {}),
      ...(patch.body !== undefined ? { body: patch.body, caption: patch.body } : {}),
      ...(patch.hashtags !== undefined ? { hashtags: patch.hashtags } : {}),
      ...(patch.coverLocalPath !== undefined
        ? {
            coverLocalPath: patch.coverLocalPath,
            // 更换本地封面时清掉旧的云端 coverUrl，防止签字时误用旧封面
            coverUrl: null,
          }
        : {}),
      ...(patch.coverUrl !== undefined
        ? {
            coverUrl: patch.coverUrl,
            ...(patch.coverUrl === null ? { coverLocalPath: null } : {}),
          }
        : {}),
      ...(patch.scheduleAt !== undefined ? { scheduleAt: patch.scheduleAt } : {}),
      ...(patch.why !== undefined ? { why: patch.why } : {}),
      ...(patch.targets !== undefined
        ? {
            targets: patch.targets,
            platforms: [...new Set(patch.targets.map((t) => t.platform.toLowerCase()))],
          }
        : {}),
    };

    try {
      const updated = updatePendingApproval(sqlite, {
        id,
        expectedVersion: parsed.data.version,
        frozenPayload: nextPayload,
      });
      return c.json({ approval: updated });
    } catch (err) {
      if (err instanceof OptimisticLockError) {
        return c.json({ error: err.message }, 409);
      }
      return c.json({ error: (err as Error).message }, 400);
    }
  });

  app.post("/api/workspaces/:id/approvals/comment-reply", async (c) => {
    const ws = getWorkspace(sqlite, c.req.param("id"));
    if (!ws) return c.json({ error: "找不到工作区" }, 404);
    const parsed = commentReplyPayloadSchema.safeParse(await c.req.json());
    if (!parsed.success) return c.json({ error: parsed.error.message }, 400);
    const sessions = listSessions(sqlite, ws.id);
    const sessionId =
      sessions[0]?.id ??
      createSession(sqlite, { id: makeId("ses"), workspaceId: ws.id, title: "评论处理" }).id;
    const approvalId = makeId("apr");
    const card = createApproval(sqlite, {
      id: approvalId,
      workspaceId: ws.id,
      sessionId,
      kind: "comment_reply",
      idempotencyKey: `cmt_${parsed.data.commentId}_${approvalId}`,
      summary: `回复 ${parsed.data.platform} 评论（${parsed.data.authorName || parsed.data.commentId}）`,
      frozenPayload: parsed.data,
    });
    return c.json({ approval: card }, 201);
  });

  async function executeApprovedCard(cardId: string, version: number) {
    const executing = transitionApproval(sqlite, {
      id: cardId,
      expectedVersion: version,
      event: { type: "start" },
    });
    const outcome = await approvalExecutor.execute(executing);
    if (outcome.ok) {
      return transitionApproval(sqlite, {
        id: cardId,
        expectedVersion: executing.version,
        event: { type: "succeed" },
        result: outcome.result,
        errorMessage: null,
      });
    }
    return transitionApproval(sqlite, {
      id: cardId,
      expectedVersion: executing.version,
      event: { type: "fail" },
      ...(outcome.result !== undefined ? { result: outcome.result } : {}),
      errorMessage: outcome.errorMessage ?? "执行失败",
    });
  }

  app.post("/api/approvals/:id/sign", async (c) => {
    const parsed = approvalActionBodySchema.safeParse(await c.req.json());
    if (!parsed.success) return c.json({ error: parsed.error.message }, 400);
    const id = c.req.param("id");
    try {
      const signed = transitionApproval(sqlite, {
        id,
        expectedVersion: parsed.data.version,
        event: { type: "sign", by: parsed.data.by },
      });
      const finalCard = await executeApprovedCard(signed.id, signed.version);
      return c.json({ approval: finalCard });
    } catch (err) {
      if (err instanceof OptimisticLockError || err instanceof IllegalTransition) {
        return c.json({ error: err.message }, 409);
      }
      return c.json({ error: (err as Error).message }, 400);
    }
  });

  app.post("/api/approvals/:id/reject", async (c) => {
    const parsed = approvalActionBodySchema.safeParse(await c.req.json());
    if (!parsed.success) return c.json({ error: parsed.error.message }, 400);
    try {
      const card = transitionApproval(sqlite, {
        id: c.req.param("id"),
        expectedVersion: parsed.data.version,
        event: { type: "reject", by: parsed.data.by },
        ...(parsed.data.reason
          ? { result: { rejectReason: parsed.data.reason }, errorMessage: null }
          : {}),
      });
      return c.json({ approval: card });
    } catch (err) {
      if (err instanceof OptimisticLockError || err instanceof IllegalTransition) {
        return c.json({ error: err.message }, 409);
      }
      return c.json({ error: (err as Error).message }, 400);
    }
  });

  app.post("/api/approvals/:id/withdraw", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { version?: number; reason?: string };
    const id = c.req.param("id");
    try {
      const existing = getApproval(sqlite, id);
      if (!existing) return c.json({ error: "找不到签核卡" }, 404);
      const card = transitionApproval(sqlite, {
        id,
        expectedVersion: typeof body.version === "number" ? body.version : existing.version,
        event: { type: "withdraw" },
        ...(body.reason ? { result: { withdrawReason: body.reason } } : {}),
      });
      return c.json({ approval: card });
    } catch (err) {
      if (err instanceof OptimisticLockError || err instanceof IllegalTransition) {
        return c.json({ error: err.message }, 409);
      }
      return c.json({ error: (err as Error).message }, 400);
    }
  });

  app.post("/api/approvals/:id/retry", async (c) => {
    const parsed = approvalActionBodySchema.safeParse(await c.req.json());
    if (!parsed.success) return c.json({ error: parsed.error.message }, 400);
    const id = c.req.param("id");
    try {
      const existing = getApproval(sqlite, id);
      if (!existing) return c.json({ error: "找不到签核卡" }, 404);

      const prevRes =
        existing.result && typeof existing.result === "object"
          ? (existing.result as {
              cloudApprovalId?: unknown;
              cloudStatus?: unknown;
              cloudVersion?: unknown;
            })
          : null;
      const cloudId = typeof prevRes?.cloudApprovalId === "string" ? prevRes.cloudApprovalId : null;
      const cloudAction = prevRes?.cloudStatus === "pending" ? "sign" : "retry";

      // 若此前已经建过云端发布单：pending 态继续走 sign，failed 态走 retry 只重发失败账号，绝不重发已成功的账号
      if (cloudId && lumiCloud.isSignedIn()) {
        const reapproved = transitionApproval(sqlite, {
          id,
          expectedVersion: parsed.data.version,
          event: { type: "retry", by: parsed.data.by },
        });
        const executing = transitionApproval(sqlite, {
          id: reapproved.id,
          expectedVersion: reapproved.version,
          event: { type: "start" },
        });
        const encoded = new TextEncoder().encode(
          JSON.stringify(
            typeof prevRes?.cloudVersion === "number" ? { version: prevRes.cloudVersion } : {},
          ),
        );
        const cloudRes = await lumiCloud.proxyRequest({
          method: "POST",
          apiPath: `approvals/${encodeURIComponent(cloudId)}/${cloudAction}`,
          body: encoded.buffer,
          contentType: "application/json",
        });
        const txt = new TextDecoder("utf-8").decode(cloudRes.body);
        let parsedCloud: {
          id?: string;
          status?: string;
          version?: number;
          result?: { targets?: Array<{ error?: string }>; summary?: string } | null;
          error?: string;
        } | null = null;
        try {
          parsedCloud = JSON.parse(txt);
        } catch {
          parsedCloud = null;
        }
        if (cloudRes.status >= 200 && cloudRes.status < 300 && parsedCloud) {
          const mergedResult = {
            cloudApprovalId: parsedCloud.id ?? cloudId,
            cloudStatus: parsedCloud.status,
            cloudVersion: parsedCloud.version,
            targets: parsedCloud.result?.targets ?? [],
            summary: parsedCloud.result?.summary,
          };
          if (parsedCloud.status === "failed") {
            const failCard = transitionApproval(sqlite, {
              id: executing.id,
              expectedVersion: executing.version,
              event: { type: "fail" },
              result: mergedResult,
              errorMessage:
                parsedCloud.result?.targets?.find((t) => t.error)?.error ||
                parsedCloud.result?.summary ||
                "重新发布仍有失败账号",
            });
            return c.json({ approval: failCard });
          }
          const okCard = transitionApproval(sqlite, {
            id: executing.id,
            expectedVersion: executing.version,
            event: { type: "succeed" },
            result: mergedResult,
            errorMessage: null,
          });
          return c.json({ approval: okCard });
        }
        const failCard = transitionApproval(sqlite, {
          id: executing.id,
          expectedVersion: executing.version,
          event: { type: "fail" },
          errorMessage: parsedCloud?.error || `云端重新发布失败 (${cloudRes.status})`,
        });
        return c.json({ approval: failCard });
      }

      const reapproved = transitionApproval(sqlite, {
        id,
        expectedVersion: parsed.data.version,
        event: { type: "retry", by: parsed.data.by },
      });
      const finalCard = await executeApprovedCard(reapproved.id, reapproved.version);
      return c.json({ approval: finalCard });
    } catch (err) {
      if (err instanceof OptimisticLockError || err instanceof IllegalTransition) {
        return c.json({ error: err.message }, 409);
      }
      return c.json({ error: (err as Error).message }, 400);
    }
  });

  app.post("/api/approvals/:id/cancel-schedule", async (c) => {
    const id = c.req.param("id");
    const existing = getApproval(sqlite, id);
    if (!existing) return c.json({ error: "找不到签核卡" }, 404);
    const body = (await c.req.json().catch(() => ({}))) as {
      connectionId?: string;
    };
    const prevRes =
      existing.result && typeof existing.result === "object"
        ? (existing.result as { cloudApprovalId?: unknown; cloudVersion?: unknown })
        : null;
    const cloudId = typeof prevRes?.cloudApprovalId === "string" ? prevRes.cloudApprovalId : null;
    if (!cloudId || !lumiCloud.isSignedIn()) {
      return c.json({ error: "当前签核卡没有可取消的云端排期记录" }, 400);
    }
    const encoded = new TextEncoder().encode(
      JSON.stringify({
        ...(typeof prevRes?.cloudVersion === "number" ? { version: prevRes.cloudVersion } : {}),
        ...(body.connectionId ? { connectionId: body.connectionId } : {}),
      }),
    );
    const res = await lumiCloud.proxyRequest({
      method: "POST",
      apiPath: `approvals/${encodeURIComponent(cloudId)}/cancel-schedule`,
      body: encoded.buffer,
      contentType: "application/json",
    });
    const txt = new TextDecoder("utf-8").decode(res.body);
    let parsedCloud: {
      id?: string;
      status?: string;
      version?: number;
      result?: { targets?: unknown[]; summary?: string } | null;
      error?: string;
    } | null = null;
    try {
      parsedCloud = JSON.parse(txt);
    } catch {
      parsedCloud = null;
    }
    if (res.status < 200 || res.status >= 300 || !parsedCloud) {
      return c.json({ error: parsedCloud?.error || `取消排期失败 (${res.status})` }, 502);
    }
    const updated = patchApprovalRecord(sqlite, {
      id: existing.id,
      result: {
        cloudApprovalId: parsedCloud.id ?? cloudId,
        cloudStatus: parsedCloud.status,
        cloudVersion: parsedCloud.version,
        targets: parsedCloud.result?.targets ?? [],
        summary: parsedCloud.result?.summary,
      },
    });
    return c.json({ approval: updated });
  });

  return { app, secrets, runManager, taskScheduler, warmupRuntimeCatalogs };
}
