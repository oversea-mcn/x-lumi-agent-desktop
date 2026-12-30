import { randomBytes, timingSafeEqual } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { extname, join } from "node:path";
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
  getApproval,
  getLocalTask,
  getRun,
  getSession,
  getWorkspace,
  listApprovals,
  listKnowledgeDocs,
  listLocalTaskRuns,
  listLocalTasks,
  listMessages,
  listProviderConfigs,
  listRunEvents,
  listScheduledTasks,
  listSessions,
  listWorkspaces,
  markInterruptedExecutionsFailed,
  OptimisticLockError,
  transitionApproval,
  updateKnowledgeDoc,
  updateLocalTask,
  updateScheduledTask,
  updateWorkspace,
  upsertProviderConfig,
} from "@lumi-desktop/db";
import {
  AcpCliEngine,
  ClaudeSdkEngine,
  CodexAppServerEngine,
  detectInstalledCliEngines,
  detectWslEnvironment,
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
};

export function createDaemonApp(options: DaemonAppOptions) {
  const { sqlite } = options;
  const secrets = options.secrets ?? new InMemorySecretStore();
  const approvalExecutor = options.approvalExecutor ?? new LumiPathApprovalExecutor(secrets);
  const lumipathClient = new LumiPathClient({
    getToken: () => secrets.getLumipathToken() ?? process.env.LUMIPATH_API_TOKEN,
  });
  const lumiCloud = options.lumiCloud ?? new LumiCloudAccountStore();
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
    const payload = await c.req.json().catch(() => null);
    if (Array.isArray(payload)) {
      const results = await Promise.all(
        payload.map((msg) =>
          handleLumiMcpRpc({ sqlite, lumiCloud }, { workspaceId, sessionId }, msg),
        ),
      );
      const bodies = results.map((r) => r.body).filter((b) => b !== undefined);
      if (bodies.length === 0) return c.body(null, 202);
      return c.json(bodies, 200);
    }
    const res = await handleLumiMcpRpc({ sqlite, lumiCloud }, { workspaceId, sessionId }, payload);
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

  // 云端 MCP 本地安全代理（本地 CLI 持短期 x-lumi-mcp-token -> Daemon 附云端登录态转 solomcn.com/api/workspaces/:wsId/mcp/*）
  const forwardCloudMcp = async (
    c: {
      req: {
        method: string;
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
    if (accept) extraHeaders.accept = accept;
    if (mcpSid) extraHeaders["mcp-session-id"] = mcpSid;
    if (lastEv) extraHeaders["last-event-id"] = lastEv;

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

  app.get("/healthz", async (c) => {
    const [mediaCaps, wsl, cliEngines] = await Promise.all([
      detectLocalMediaCapabilities(),
      detectWslEnvironment(),
      detectInstalledCliEngines(),
    ]);
    const isWslGuest = process.platform === "linux" && Boolean(process.env.WSL_DISTRO_NAME);
    return c.json({
      ok: true,
      platform: process.platform,
      arch: process.arch,
      hostKind: isWslGuest ? "wsl" : "local",
      wslDistro: process.env.WSL_DISTRO_NAME ?? null,
      activeRuns: runManager.listActiveRunIds().length,
      wsl,
      media: mediaCaps,
      cliEngines,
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
      return {
        provider: id,
        label: preset.label,
        requiresApiKey: preset.requiresApiKey,
        wireApi: preset.wireApi,
        baseUrl: saved?.baseUrl ?? preset.defaultBaseUrl,
        defaultModel: saved?.defaultModel ?? preset.defaultModel,
        hasApiKey: secrets.hasProviderApiKey(id) || Boolean(saved?.hasApiKey),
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
    const workspace = createWorkspace(sqlite, {
      id: makeId("ws"),
      name: parsed.data.name,
      brandTag: parsed.data.brandTag,
      rootDir: normalizedRoot,
      extraMountDirs: parsed.data.extraMountDirs,
      defaultEngine: parsed.data.defaultEngine ?? "pi",
      defaultModel: parsed.data.defaultModel ?? {
        provider: "openrouter",
        modelId: PROVIDER_PRESETS.openrouter.defaultModel,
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
      ws = createWorkspace(sqlite, {
        id: cloudWorkspaceId,
        name,
        brandTag: "",
        rootDir: resolvedRoot,
        defaultEngine: defaultEngine ?? "pi",
        defaultModel: defaultModel ?? {
          provider: "openrouter",
          modelId: PROVIDER_PRESETS.openrouter.defaultModel,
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

  app.get("/api/workspaces/:id/media", (c) => {
    const ws = getWorkspace(sqlite, c.req.param("id"));
    if (!ws) return c.json({ error: "找不到工作区" }, 404);
    const items = [ws.rootDir, ...ws.extraMountDirs].flatMap((dir) => scanLocalMediaDir(dir, 200));
    return c.json({ rootDir: ws.rootDir, items });
  });

  // 本机视频/图片流式预览接口（严格路径白名单 + HTTP Range 拖动播放）
  app.get("/api/workspaces/:id/media/file", (c) => {
    const ws = getWorkspace(sqlite, c.req.param("id"));
    if (!ws) return c.json({ error: "找不到工作区" }, 404);
    const reqPath = c.req.query("path");
    if (!reqPath) return c.json({ error: "缺少 path 参数" }, 400);
    let safePath: string;
    try {
      safePath = assertPathWithinRoots(reqPath, [ws.rootDir, ...ws.extraMountDirs]);
    } catch {
      return c.json({ error: "无权访问该路径" }, 403);
    }
    if (!existsSync(safePath)) return c.json({ error: "文件不存在" }, 404);

    const st = statSync(safePath);
    const mime = MIME_BY_EXT[extname(safePath).toLowerCase()] ?? "application/octet-stream";
    const range = c.req.header("range");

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
        "content-type": mime,
        "accept-ranges": "bytes",
        "content-length": String(st.size),
      },
    });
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

  app.post("/api/local-tasks/:id/cancel", (c) => {
    const rec = getLocalTask(sqlite, c.req.param("id"));
    if (!rec) return c.json({ error: "找不到定时任务" }, 404);
    const updated = updateLocalTask(sqlite, rec.id, {
      enabled: false,
      status: "canceled",
      nextRunAt: null,
      finishedAt: Date.now(),
    });
    return c.json(toTaskItemDto(updated, false));
  });

  app.delete("/api/local-tasks/:id", (c) => {
    return c.json({ ok: deleteLocalTask(sqlite, c.req.param("id")) });
  });

  app.get("/api/local-tasks/:id/runs", (c) => {
    const limit = Number(c.req.query("limit") ?? 50);
    const runs = listLocalTaskRuns(sqlite, c.req.param("id"), Number.isFinite(limit) ? limit : 50);
    return c.json({ items: runs.map(toTaskRunItemDto) });
  });

  app.post("/api/local-task-runs/:runId/retry", (c) => {
    const res = taskScheduler.retryTaskRun(c.req.param("runId"));
    if (res.reason === "not_found") return c.json({ error: "找不到运行记录" }, 404);
    return c.json({
      executed: res.executed,
      reason: res.reason,
      task: res.task ? toTaskItemDto(res.task, taskScheduler.isRunning(res.task.id)) : null,
      run: res.run ? toTaskRunItemDto(res.run) : null,
    });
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
    const session = createSession(sqlite, {
      id: makeId("ses"),
      workspaceId: ws.id,
      title: parsed.data.title,
      engineKind: parsed.data.engineKind ?? ws.defaultEngine,
      parentSessionId: parsed.data.parentSessionId,
    });
    return c.json({ session }, 201);
  });

  app.get("/api/sessions/:id/messages", (c) => {
    return c.json({ messages: listMessages(sqlite, c.req.param("id")) });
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
        engineKind: "pi",
        supportsSteer: true,
        currentModel: workspace.defaultModel.modelId,
        models: [
          { value: "deepseek/deepseek-v4.1-flash-1214", name: "DeepSeek 4.1 Flash" },
          { value: "deepseek/deepseek-v3.2", name: "DeepSeek V3.2" },
          { value: "qwen/qwen3-235b-a22b", name: "Qwen 3" },
        ],
        currentEffort: null,
        efforts: [],
        contextUsedTokens: 0,
        contextWindowTokens: workspace.defaultModel.contextWindow ?? 160_000,
        contextPercent: 0,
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
      const mcpServers = await runManager.resolveSessionMcpServers(workspace.id, sessionId);
      const state = await engine.getSessionRuntimeState(sessionId, workspace.rootDir, {
        externalSessionId: session.engineKind === engineKind ? session.externalSessionId : null,
        mcpServers,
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
      const mcpServers = await runManager.resolveSessionMcpServers(workspace.id, sessionId);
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
          mcpServers,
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

  return { app, secrets, runManager, taskScheduler };
}
