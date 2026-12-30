import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "@lumi-desktop/db";
import type { LumiAgentEngine } from "@lumi-desktop/engine-core";
import { afterEach, describe, expect, it } from "vitest";
import { createDaemonApp } from "./app.ts";

describe("daemon HTTP + SSE contract", () => {
  const temps: string[] = [];

  afterEach(() => {
    for (const d of temps.splice(0)) {
      rmSync(d, { recursive: true, force: true });
    }
  });

  it("never leaks BYOK keys and runs workspace -> media -> approval flow end-to-end", async () => {
    const wsDir = mkdtempSync(join(tmpdir(), "lumi-daemon-ws-"));
    temps.push(wsDir);
    writeFileSync(join(wsDir, "launch.mp4"), "video-bytes");

    const fakePiEngine: LumiAgentEngine = {
      kind: "pi",
      async runTurn(request) {
        request.onEvent({
          type: "run_started",
          runId: request.runId,
          engineKind: "pi",
          at: Date.now(),
        });
        const card = await request.approvals.createPublishApproval({
          workspaceId: request.workspaceId,
          sessionId: request.sessionId,
          runId: request.runId,
          summary: "发布到 tiktok, youtube：秋季新品首发",
          payload: {
            platforms: ["tiktok", "youtube"],
            title: "秋季新品首发",
            caption: "实拍测评",
            mediaPaths: ["launch.mp4"],
            hashtags: ["unboxing"],
          },
        });
        request.onEvent({
          type: "approval_created",
          runId: request.runId,
          approvalId: card.approvalId,
          kind: card.kind,
          summary: card.summary,
          at: Date.now(),
        });
        return {
          assistantText: "已生成发布签核卡，请核对后点击签字发布。",
          status: "waiting_approval",
        };
      },
      async cancel() {},
    };

    const db = openDatabase(":memory:");
    try {
      const { app } = createDaemonApp({
        sqlite: db.sqlite,
        piEngine: fakePiEngine,
      });

      // 1. 写入 BYOK Key，查询接口绝不泄露明文
      const putKey = await app.request("/api/providers/openrouter", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ apiKey: "sk-or-secret-xyz" }),
      });
      expect(putKey.status).toBe(200);

      const getProviders = await app.request("/api/providers");
      const providersText = await getProviders.text();
      expect(providersText).not.toContain("sk-or-secret-xyz");
      const providersJson = JSON.parse(providersText) as {
        providers: Array<{ provider: string; hasApiKey: boolean }>;
      };
      expect(providersJson.providers.find((p) => p.provider === "openrouter")?.hasApiKey).toBe(
        true,
      );

      // 2. 创建品牌工作区并扫描本地素材
      const createWs = await app.request("/api/workspaces", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "SoloMCN Demo", brandTag: "3C出海", rootDir: wsDir }),
      });
      expect(createWs.status).toBe(201);
      const { workspace, defaultSession } = (await createWs.json()) as {
        workspace: { id: string };
        defaultSession: { id: string };
      };

      const mediaRes = await app.request(`/api/workspaces/${workspace.id}/media`);
      const mediaJson = (await mediaRes.json()) as { items: Array<{ name: string }> };
      expect(mediaJson.items.map((i) => i.name)).toContain("launch.mp4");

      // 3. 发起回合，流式读到 approval_created 与 run_done
      const turnRes = await app.request(`/api/sessions/${defaultSession.id}/turns`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ prompt: "帮我把 launch.mp4 提议发布到 TikTok 和 YouTube" }),
      });
      expect(turnRes.status).toBe(202);
      const { runId } = (await turnRes.json()) as { runId: string };

      const sseRes = await app.request(`/api/runs/${runId}/events`);
      expect(sseRes.status).toBe(200);
      const sseText = await sseRes.text();
      expect(sseText).toContain("approval_created");
      expect(sseText).toContain("run_done");

      // 4. 查询生成的签核卡，签字后因未配置 LumiPath Token 应诚实失败（不伪造成功）
      const aprListRes = await app.request(`/api/approvals?workspaceId=${workspace.id}`);
      const aprList = (await aprListRes.json()) as {
        approvals: Array<{ id: string; status: string; version: number }>;
      };
      expect(aprList.approvals).toHaveLength(1);
      const card = aprList.approvals[0];
      if (!card) throw new Error("expected approval card");
      expect(card.status).toBe("pending");

      const signRes = await app.request(`/api/approvals/${card.id}/sign`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ version: card.version, by: "owner" }),
      });
      expect(signRes.status).toBe(200);
      const signed = (await signRes.json()) as {
        approval: { status: string; errorMessage: string | null };
      };
      expect(signed.approval.status).toBe("failed");
      expect(signed.approval.errorMessage).toContain("LumiPath");

      // 5. 验证内置运营技能、知识库、定时任务与本地素材安全流式读取
      const skillsRes = await app.request("/api/skills");
      const skillsJson = (await skillsRes.json()) as { skills: Array<{ name: string }> };
      expect(skillsJson.skills.length).toBeGreaterThanOrEqual(15);

      const knoRes = await app.request(`/api/workspaces/${workspace.id}/knowledge`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          category: "brand_profile",
          title: "品牌手册",
          content: "专注北美 3C 出海短视频",
        }),
      });
      expect(knoRes.status).toBe(201);

      const taskRes = await app.request(`/api/workspaces/${workspace.id}/tasks`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: "每日选题",
          prompt: "/topic 输出 3 个选题",
          intervalMinutes: 1440,
        }),
      });
      expect(taskRes.status).toBe(201);

      const fileRes = await app.request(
        `/api/workspaces/${workspace.id}/media/file?path=${encodeURIComponent(join(wsDir, "launch.mp4"))}`,
      );
      expect(fileRes.status).toBe(200);
      expect(await fileRes.text()).toBe("video-bytes");

      const escapeRes = await app.request(
        `/api/workspaces/${workspace.id}/media/file?path=${encodeURIComponent("/etc/passwd")}`,
      );
      expect(escapeRes.status).toBe(403);

      // 6. 验证反重力 CLI 检测项已注册 & Lumi 账号端点不泄露 Cookie
      const healthRes = await app.request("/healthz");
      expect(healthRes.status).toBe(200);
      const healthJson = (await healthRes.json()) as {
        cliEngines: Array<{ kind: string }>;
      };
      expect(healthJson.cliEngines.some((c) => c.kind === "acp-antigravity")).toBe(true);

      const accRes = await app.request("/api/lumi-account");
      expect(accRes.status).toBe(200);
      const accJson = (await accRes.json()) as { signedIn: boolean };
      expect(accJson.signedIn).toBe(false);

      const delAccRes = await app.request("/api/lumi-account/session", { method: "DELETE" });
      expect(delAccRes.status).toBe(200);

      // 7. 云端透传代理：未登录返回 401，且拒绝路径遍历
      const cloudUnauth = await app.request("/api/cloud/workspaces");
      expect(cloudUnauth.status).toBe(401);

      const cloudTraversal = await app.request("/api/cloud/workspaces/..%2Fsecret");
      expect([400, 401]).toContain(cloudTraversal.status);

      // 8. 云端品牌空间与本机目录 1:1 绑定（幂等 + 支持改绑目录）
      const bind1 = await app.request("/api/workspaces/ensure-cloud", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          cloudWorkspaceId: "ws_cloud_superi",
          name: "superi",
          rootDir: wsDir,
        }),
      });
      expect(bind1.status).toBe(200);
      const bind1Json = (await bind1.json()) as {
        workspace: { id: string; name: string; rootDir: string };
        sessions: Array<{ id: string }>;
      };
      expect(bind1Json.workspace.id).toBe("ws_cloud_superi");
      expect(bind1Json.workspace.rootDir).toBe(wsDir);
      expect(bind1Json.sessions.length).toBeGreaterThanOrEqual(1);

      const bind2 = await app.request("/api/workspaces/ensure-cloud", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          cloudWorkspaceId: "ws_cloud_superi",
          name: "superi-renamed",
        }),
      });
      expect(bind2.status).toBe(200);
      const bind2Json = (await bind2.json()) as {
        workspace: { id: string; name: string; rootDir: string };
        sessions: Array<{ id: string }>;
      };
      expect(bind2Json.workspace.name).toBe("superi-renamed");
      expect(bind2Json.workspace.rootDir).toBe(wsDir);
      expect(bind2Json.sessions[0]?.id).toBe(bind1Json.sessions[0]?.id);
    } finally {
      db.close();
    }
  });

  it("manages 100% local scheduled tasks lifecycle (preview, create, pause, resume, run-now, runs, cancel)", async () => {
    const wsDir = mkdtempSync(join(tmpdir(), "lumi-daemon-tasks-"));
    temps.push(wsDir);

    const fakePiEngine: LumiAgentEngine = {
      kind: "pi",
      async runTurn(request) {
        request.onEvent({
          type: "run_started",
          runId: request.runId,
          engineKind: "pi",
          at: Date.now(),
        });
        return {
          assistantText: "本地巡检完成：发现 2 条高意向评论。",
          status: "completed",
        };
      },
      async cancel() {},
    };

    const db = openDatabase(":memory:");
    try {
      const { app } = createDaemonApp({
        sqlite: db.sqlite,
        piEngine: fakePiEngine,
      });

      const wsRes = await app.request("/api/workspaces", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Local Tasks WS", rootDir: wsDir }),
      });
      const { workspace } = (await wsRes.json()) as { workspace: { id: string } };

      // 1. 预览自然语言定时规则
      const previewRes = await app.request("/api/local-tasks/preview-schedule", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ scheduleText: "每天 09:00 检查本地素材", count: 3 }),
      });
      expect(previewRes.status).toBe(200);
      const preview = (await previewRes.json()) as {
        schedule: { kind: string; expr?: string } | null;
        nextRuns: string[];
      };
      expect(preview.schedule?.kind).toBe("cron");
      expect(preview.nextRuns).toHaveLength(3);

      // 2. 创建本地定时任务（cron）
      const createRes = await app.request(`/api/workspaces/${workspace.id}/local-tasks`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          title: "每日本地巡检",
          prompt: "检查本地素材并整理摘要",
          schedule: preview.schedule,
          sessionMode: "isolated",
        }),
      });
      expect(createRes.status).toBe(201);
      const created = (await createRes.json()) as {
        id: string;
        status: string;
        nextRunAt: string | null;
      };
      expect(created.status).toBe("pending");
      expect(created.nextRunAt).not.toBeNull();

      // 3. 暂停与恢复
      const pauseRes = await app.request(`/api/local-tasks/${created.id}/pause`, {
        method: "POST",
      });
      expect(((await pauseRes.json()) as { status: string }).status).toBe("paused");

      const resumeRes = await app.request(`/api/local-tasks/${created.id}/resume`, {
        method: "POST",
      });
      const resumed = (await resumeRes.json()) as { status: string; nextRunAt: string | null };
      expect(resumed.status).toBe("pending");
      expect(resumed.nextRunAt).not.toBeNull();

      // 4. 立即运行并等待完成，验证运行历史与本地会话
      const runNowRes = await app.request(`/api/local-tasks/${created.id}/run-now`, {
        method: "POST",
      });
      const runNow = (await runNowRes.json()) as {
        executed: boolean;
        run: { id: string; conversationId: string | null } | null;
      };
      expect(runNow.executed).toBe(true);
      expect(runNow.run?.conversationId).toBeTruthy();

      await new Promise((r) => setTimeout(r, 80));

      const runsRes = await app.request(`/api/local-tasks/${created.id}/runs`);
      const runsJson = (await runsRes.json()) as {
        items: Array<{ status: string; summary: string | null }>;
      };
      expect(runsJson.items).toHaveLength(1);
      expect(runsJson.items[0]?.status).toBe("succeeded");
      expect(runsJson.items[0]?.summary).toContain("本地巡检完成");

      // 5. 停止/归档
      const cancelRes = await app.request(`/api/local-tasks/${created.id}/cancel`, {
        method: "POST",
      });
      expect(((await cancelRes.json()) as { status: string }).status).toBe("canceled");

      // 6. 验证定时任务已写入本地站内通知，且支持单条/全部已读
      const notifRes = await app.request(`/api/workspaces/${workspace.id}/local-notifications`);
      expect(notifRes.status).toBe(200);
      const notifJson = (await notifRes.json()) as {
        items: Array<{ id: string; title: string; readAt: string | null }>;
        unreadCount: number;
      };
      expect(notifJson.items.length).toBeGreaterThanOrEqual(1);
      expect(notifJson.unreadCount).toBeGreaterThanOrEqual(1);
      const firstNotif = notifJson.items[0];
      if (!firstNotif) throw new Error("expected local notification");
      const readRes = await app.request(`/api/local-notifications/${firstNotif.id}/read`, {
        method: "POST",
      });
      expect(readRes.status).toBe(200);
      const readAllRes = await app.request(
        `/api/workspaces/${workspace.id}/local-notifications/read-all`,
        { method: "POST" },
      );
      expect(readAllRes.status).toBe(200);
      const afterRead = (await (
        await app.request(`/api/workspaces/${workspace.id}/local-notifications`)
      ).json()) as { unreadCount: number };
      expect(afterRead.unreadCount).toBe(0);
    } finally {
      db.close();
    }
  });

  it("supports session rename, pin ordering, delete guard, auto-title, and document media classification", async () => {
    const wsDir = mkdtempSync(join(tmpdir(), "lumi-daemon-sess-"));
    temps.push(wsDir);
    writeFileSync(join(wsDir, "report.html"), "<h1>Weekly Report</h1>");
    writeFileSync(join(wsDir, "notes.md"), "# Notes");

    const gate: { release: (() => void) | null } = { release: null };
    const blockingEngine: LumiAgentEngine = {
      kind: "pi",
      async runTurn(request) {
        request.onEvent({
          type: "run_started",
          runId: request.runId,
          engineKind: "pi",
          at: Date.now(),
        });
        await new Promise<void>((resolve) => {
          gate.release = resolve;
        });
        return { assistantText: "done", status: "completed" };
      },
      async cancel() {
        gate.release?.();
      },
    };

    const db = openDatabase(":memory:");
    try {
      const { app } = createDaemonApp({
        sqlite: db.sqlite,
        piEngine: blockingEngine,
      });

      const wsRes = await app.request("/api/workspaces", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Sess WS", rootDir: wsDir }),
      });
      const { workspace, defaultSession } = (await wsRes.json()) as {
        workspace: { id: string };
        defaultSession: { id: string };
      };

      // 文档文件扫描与 MIME 校验
      const mediaRes = await app.request(`/api/workspaces/${workspace.id}/media`);
      const mediaJson = (await mediaRes.json()) as {
        items: Array<{ name: string; kind: string }>;
      };
      expect(mediaJson.items.find((i) => i.name === "report.html")?.kind).toBe("document");
      expect(mediaJson.items.find((i) => i.name === "notes.md")?.kind).toBe("document");
      const htmlFileRes = await app.request(
        `/api/workspaces/${workspace.id}/media/file?path=${encodeURIComponent(join(wsDir, "report.html"))}`,
      );
      expect(htmlFileRes.headers.get("content-type")).toContain("text/html");

      // 创建第二个会话并置顶
      const s2Res = await app.request(`/api/workspaces/${workspace.id}/sessions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: "对话 2" }),
      });
      const { session: s2 } = (await s2Res.json()) as { session: { id: string } };

      const patchRes = await app.request(`/api/sessions/${s2.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: "重要周报", pinned: true }),
      });
      expect(patchRes.status).toBe(200);
      const patched = (await patchRes.json()) as {
        session: { title: string; pinnedAt: number | null };
      };
      expect(patched.session.title).toBe("重要周报");
      expect(patched.session.pinnedAt).not.toBeNull();

      // 发起回合触发默认标题自动生成 + 运行中删除返回 409
      const turnRes = await app.request(`/api/sessions/${defaultSession.id}/turns`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ prompt: "帮我整理本周 TikTok 涨粉复盘" }),
      });
      expect(turnRes.status).toBe(202);

      const delBusy = await app.request(`/api/sessions/${defaultSession.id}`, {
        method: "DELETE",
      });
      expect(delBusy.status).toBe(409);

      // 结束回合后验证自动命名 & 允许删除
      gate.release?.();
      await new Promise((r) => setTimeout(r, 40));

      const listAfter = (await (
        await app.request(`/api/workspaces/${workspace.id}/sessions`)
      ).json()) as { sessions: Array<{ id: string; title: string; pinnedAt: number | null }> };
      expect(listAfter.sessions[0]?.id).toBe(s2.id); // 置顶排第一
      const renamedDefault = listAfter.sessions.find((s) => s.id === defaultSession.id);
      expect(renamedDefault?.title).toContain("TikTok");

      const delOk = await app.request(`/api/sessions/${defaultSession.id}`, {
        method: "DELETE",
      });
      expect(delOk.status).toBe(200);
    } finally {
      gate.release?.();
      db.close();
    }
  });

  it("auto-routes Lumi built-in (pi) OpenRouter calls through cloud LLM proxy when signed in without local key", async () => {
    const wsDir = mkdtempSync(join(tmpdir(), "lumi-cloud-llm-"));
    temps.push(wsDir);

    let capturedModel: {
      provider: string;
      modelId: string;
      wireApi?: string;
      baseUrl?: string;
    } | null = null;
    let capturedApiKey: string | undefined;

    const fakePiEngine: LumiAgentEngine = {
      kind: "pi",
      async runTurn(req) {
        capturedModel = req.model;
        capturedApiKey = req.secrets.getProviderApiKey("openrouter");
        return { assistantText: "ok", status: "completed" };
      },
      async cancel() {},
    };

    const proxyStreamCalls: Array<{
      apiPath: string;
      extraHeaders?: Record<string, string>;
    }> = [];
    const fakeLumiCloud = {
      isSignedIn: () => true,
      getSnapshot: () => ({
        signedIn: true,
        siteOrigin: "https://www.solomcn.com",
        user: {
          userId: "usr_1",
          email: "ops@example.com",
          tenantId: "ten_1",
          tenantName: "Demo",
          role: "owner",
        },
        workspaces: [{ id: "ws_cloud_1", name: "Brand A" }],
        connections: [],
        syncedAt: Date.now(),
        syncError: null,
      }),
      resolveCloudWorkspaceIdForProxy: () => "ws_cloud_1",
      fetchWorkspaceCloudMcpCapabilities: async () => ({
        cloudMcpSupported: false,
        hasMetaAds: false,
        hasTiktokAds: false,
        customSlugs: [],
      }),
      fetchWorkspaceKnowledge: async () => [],
      fetchWorkspaceConnections: async () => [],
      fetchWorkspaceCustomSkills: async () => [],
      proxyStream: async (input: { apiPath: string; extraHeaders?: Record<string, string> }) => {
        proxyStreamCalls.push({ apiPath: input.apiPath, extraHeaders: input.extraHeaders });
        const chunk = new TextEncoder().encode("event: message_start\ndata: {}\n\n");
        return {
          status: 200,
          contentType: "text/event-stream",
          bodyStream: new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(chunk);
              controller.close();
            },
          }),
        };
      },
    };

    const db = openDatabase(":memory:");
    try {
      const { app } = createDaemonApp({
        sqlite: db.sqlite,
        piEngine: fakePiEngine,
        lumiCloud: fakeLumiCloud as unknown as Parameters<typeof createDaemonApp>[0]["lumiCloud"],
        daemonSelfUrl: "http://127.0.0.1:18710",
        mcpAuthToken: "loopback_secret_tok",
      });

      // 未填本机 Key 时，/api/providers 应标识 openrouter 已通过云端托管就绪
      const providersRes = await app.request("/api/providers");
      const providersJson = (await providersRes.json()) as {
        providers: Array<{ provider: string; hasApiKey: boolean; cloudManaged?: boolean }>;
      };
      const or = providersJson.providers.find((p) => p.provider === "openrouter");
      expect(or?.hasApiKey).toBe(true);
      expect(or?.cloudManaged).toBe(true);

      const createWs = await app.request("/api/workspaces", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Brand A", rootDir: wsDir }),
      });
      const { defaultSession } = (await createWs.json()) as { defaultSession: { id: string } };

      const turnRes = await app.request(`/api/sessions/${defaultSession.id}/turns`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ prompt: "hello" }),
      });
      expect(turnRes.status).toBe(202);
      await new Promise((r) => setTimeout(r, 40));

      expect(capturedModel).toMatchObject({
        provider: "openrouter",
        wireApi: "anthropic-messages",
        baseUrl: "http://127.0.0.1:18710/llm/cloud/ws_cloud_1",
      });
      expect(capturedApiKey).toBe("loopback_secret_tok");

      // 本地模型代理路由：无有效 token 拒绝 401，带有效 x-api-key 流式透传到云端
      const denied = await app.request("/llm/cloud/ws_cloud_1/v1/messages", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      expect(denied.status).toBe(401);

      const proxied = await app.request("/llm/cloud/ws_cloud_1/v1/messages", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": "loopback_secret_tok",
          "anthropic-version": "2023-06-01",
        },
        body: JSON.stringify({ model: "deepseek/deepseek-v4.1-flash-1214", stream: true }),
      });
      expect(proxied.status).toBe(200);
      expect(proxied.headers.get("content-type")).toBe("text/event-stream");
      expect(await proxied.text()).toContain("message_start");
      expect(proxyStreamCalls[0]).toEqual({
        apiPath: "workspaces/ws_cloud_1/llm/v1/messages",
        extraHeaders: { "anthropic-version": "2023-06-01" },
      });
    } finally {
      db.close();
    }
  });
});
