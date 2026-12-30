import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRun, openDatabase } from "@lumi-desktop/db";
import { afterEach, describe, expect, it } from "vitest";
import { createDaemonApp } from "./app.ts";
import { LumiCloudAccountStore } from "./lumi-cloud.ts";

describe("local Lumi Streamable HTTP MCP server", () => {
  const temps: string[] = [];

  afterEach(() => {
    for (const d of temps.splice(0)) {
      rmSync(d, { recursive: true, force: true });
    }
  });

  it("enforces token auth, serves tools/list, proxies cloud comments, and creates local approval/task", async () => {
    const wsDir = mkdtempSync(join(tmpdir(), "lumi-mcp-ws-"));
    temps.push(wsDir);

    const fakeCloud = new LumiCloudAccountStore();
    // 模拟已登录云端并拦截代理请求返回真实评论结构
    fakeCloud.isSignedIn = () => true;
    fakeCloud.fetchWorkspaceConnections = async () => [
      {
        connectionId: "conn_fb_1",
        platform: "facebook",
        username: "ciweixingqiu",
        displayName: "刺猬星球",
      },
    ];
    fakeCloud.proxyRequest = async (req) => {
      if (req.apiPath.endsWith("/comments")) {
        const payload = JSON.stringify({
          comments: [
            {
              id: "cmt_101",
              platform: "facebook",
              authorName: "Lin",
              text: "請問這款包台灣可以寄嗎？",
            },
          ],
        });
        return {
          status: 200,
          contentType: "application/json",
          body: new TextEncoder().encode(payload).buffer,
        };
      }
      return {
        status: 404,
        contentType: "application/json",
        body: new TextEncoder().encode(JSON.stringify({ error: "not found" })).buffer,
      };
    };

    const db = openDatabase(":memory:");
    try {
      const { app } = createDaemonApp({
        sqlite: db.sqlite,
        lumiCloud: fakeCloud,
        mcpAuthToken: "test-mcp-secret",
      });

      const wsRes = await app.request("/api/workspaces", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "刺猬星球", rootDir: wsDir }),
      });
      const { workspace, defaultSession } = (await wsRes.json()) as {
        workspace: { id: string };
        defaultSession: { id: string };
      };
      const mcpUrl = `/mcp/lumi/${workspace.id}?sessionId=${defaultSession.id}`;

      // 1. 缺少令牌应拒绝
      const unauth = await app.request(mcpUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      });
      expect(unauth.status).toBe(401);

      const postMcp = async (body: unknown) =>
        app.request(mcpUrl, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-lumi-mcp-token": "test-mcp-secret",
          },
          body: JSON.stringify(body),
        });

      // 2. initialize + tools/list
      const initRes = await postMcp({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-03-26" },
      });
      expect(initRes.status).toBe(200);

      const listRes = await postMcp({ jsonrpc: "2.0", id: 2, method: "tools/list" });
      const listJson = (await listRes.json()) as {
        result: { tools: Array<{ name: string }> };
      };
      const toolNames = listJson.result.tools.map((t) => t.name);
      expect(toolNames).toContain("list_connections");
      expect(toolNames).toContain("fetch_comments");
      expect(toolNames).toContain("propose_comment_reply");
      expect(toolNames).toContain("create_scheduled_task");

      // 3. 调用 fetch_comments 返回真实评论
      const cmtRes = await postMcp({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "fetch_comments", arguments: { platform: "facebook", limit: 10 } },
      });
      const cmtJson = (await cmtRes.json()) as {
        result: { content: Array<{ text: string }>; isError?: boolean };
      };
      expect(cmtJson.result.isError).toBeUndefined();
      expect(cmtJson.result.content[0]?.text).toContain("請問這款包台灣可以寄嗎");

      // 4. 调用 propose_comment_reply 生成本地待签核卡（绝不直发）
      const propRes = await postMcp({
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: {
          name: "propose_comment_reply",
          arguments: {
            platform: "facebook",
            accountId: "conn_fb_1",
            commentId: "cmt_101",
            commentAuthor: "Lin",
            replyText: "可以寄台灣喔，私訊我們為您安排！",
          },
        },
      });
      const propJson = (await propRes.json()) as {
        result: { content: Array<{ text: string }> };
      };
      expect(propJson.result.content[0]?.text).toContain("apr_");

      // 5. 调用 create_scheduled_task 写入本地定时任务
      const tskRes = await postMcp({
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: {
          name: "create_scheduled_task",
          arguments: {
            title: "每日评论汇总",
            prompt: "拉取最新评论并分类整理",
            scheduleText: "每天 09:00",
          },
        },
      });
      const tskJson = (await tskRes.json()) as {
        result: { content: Array<{ text: string }> };
      };
      expect(tskJson.result.content[0]?.text).toContain("tsk_");

      // 6. 云端 MCP 本地代理端点鉴权与转发
      const cloudUnauth = await app.request(`/mcp/cloud/${workspace.id}/lumi`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      });
      expect(cloudUnauth.status).toBe(401);

      let capturedPath = "";
      fakeCloud.proxyRequest = async (req) => {
        capturedPath = req.apiPath;
        return {
          status: 200,
          contentType: "application/json",
          body: new TextEncoder().encode(
            JSON.stringify({ jsonrpc: "2.0", id: 1, result: { tools: [] } }),
          ).buffer,
        };
      };
      const cloudOk = await app.request(`/mcp/cloud/${workspace.id}/meta-ads`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-lumi-mcp-token": "test-mcp-secret",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      });
      expect(cloudOk.status).toBe(200);
      expect(capturedPath).toBe(`workspaces/${workspace.id}/mcp/meta-ads`);

      const cloudBlocked = await app.request(`/mcp/cloud/${workspace.id}/workbench`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-lumi-mcp-token": "test-mcp-secret",
        },
        body: "{}",
      });
      expect(cloudBlocked.status).toBe(404);
    } finally {
      db.close();
    }
  });

  it("proposes rich publish card via MCP, supports local edit/cover, and publishes via cloud endpoint on sign", async () => {
    const wsDir = mkdtempSync(join(tmpdir(), "lumi-mcp-pub-"));
    temps.push(wsDir);
    writeFileSync(join(wsDir, "ep15.mp4"), "fake-mp4-content");
    writeFileSync(join(wsDir, "ep15.jpg"), "fake-jpg-content");

    const fakeCloud = new LumiCloudAccountStore();
    fakeCloud.isSignedIn = () => true;
    fakeCloud.fetchWorkspaceConnections = async () => [
      {
        connectionId: "conn_tt_1",
        platform: "tiktok",
        username: "demo_creator",
        displayName: "Demo Creator",
      },
    ];

    const cloudCalls: Array<{ method: string; apiPath: string; body?: unknown }> = [];
    fakeCloud.proxyRequest = async (req) => {
      const parsedBody = req.body
        ? JSON.parse(new TextDecoder("utf-8").decode(req.body))
        : undefined;
      cloudCalls.push({ method: req.method, apiPath: req.apiPath, body: parsedBody });
      if (req.apiPath.endsWith("/approvals") && req.method === "POST") {
        return {
          status: 201,
          contentType: "application/json",
          body: new TextEncoder().encode(
            JSON.stringify({
              id: "apv_cloud_99",
              status: "pending",
              version: 1,
              result: null,
            }),
          ).buffer,
        };
      }
      if (req.apiPath === "approvals/apv_cloud_99/sign" && req.method === "POST") {
        return {
          status: 200,
          contentType: "application/json",
          body: new TextEncoder().encode(
            JSON.stringify({
              id: "apv_cloud_99",
              status: "succeeded",
              version: 3,
              result: {
                targets: [
                  {
                    connectionId: "conn_tt_1",
                    platform: "tiktok",
                    handle: "@demo_creator",
                    status: "succeeded",
                    idempotencyKey: "k1",
                    postUrl: "https://www.tiktok.com/@demo_creator/video/999",
                    updatedAt: "2026-12-30T03:00:00.000Z",
                  },
                ],
                summary: "1 个已发布",
              },
            }),
          ).buffer,
        };
      }
      if (req.apiPath === "approvals/apv_cloud_99") {
        return {
          status: 200,
          contentType: "application/json",
          body: new TextEncoder().encode(
            JSON.stringify({
              id: "apv_cloud_99",
              status: "succeeded",
              version: 3,
              result: {
                targets: [
                  {
                    connectionId: "conn_tt_1",
                    platform: "tiktok",
                    handle: "@demo_creator",
                    status: "succeeded",
                    idempotencyKey: "k1",
                    postUrl: "https://www.tiktok.com/@demo_creator/video/999",
                    updatedAt: "2026-12-30T03:00:05.000Z",
                  },
                ],
                summary: "1 个已发布",
              },
            }),
          ).buffer,
        };
      }
      return {
        status: 404,
        contentType: "application/json",
        body: new TextEncoder().encode(JSON.stringify({ error: "not found" })).buffer,
      };
    };

    const db = openDatabase(":memory:");
    try {
      const { app } = createDaemonApp({
        sqlite: db.sqlite,
        lumiCloud: fakeCloud,
        mcpAuthToken: "pub-secret",
      });

      const wsRes = await app.request("/api/workspaces", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "ShortDrama", rootDir: wsDir }),
      });
      const { workspace, defaultSession } = (await wsRes.json()) as {
        workspace: { id: string };
        defaultSession: { id: string };
      };

      // 1. MCP propose_publish（携带本地视频 + 封面 + HTTPS 跳过 OSS 上传路径测试）
      const propRes = await app.request(
        `/mcp/lumi/${workspace.id}?sessionId=${defaultSession.id}`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-lumi-mcp-token": "pub-secret",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: {
              name: "propose_publish",
              arguments: {
                platforms: ["tiktok"],
                title: "The Seahorse Heir - EP 15",
                body: "EP 15 short clip",
                hashtags: ["#TheSeahorseHeir", "fyp"],
                mediaPaths: ["https://cdn.example.com/ep15.mp4"],
                coverPath: "https://cdn.example.com/ep15.jpg",
              },
            },
          }),
        },
      );
      expect(propRes.status).toBe(200);
      const propJson = (await propRes.json()) as {
        result: { content: Array<{ text: string }>; isError?: boolean };
      };
      expect(propJson.result.isError).toBeUndefined();
      const createdPayload = JSON.parse(propJson.result.content[0]?.text ?? "{}") as {
        approvalId: string;
        targets: Array<{ connectionId: string; platform: string; handle?: string }>;
      };
      expect(createdPayload.approvalId).toMatch(/^apr_/);
      expect(createdPayload.targets[0]).toMatchObject({
        connectionId: "conn_tt_1",
        platform: "tiktok",
        handle: "@demo_creator",
      });

      // 2. PATCH /api/approvals/:id 本地编辑文案
      const editRes = await app.request(`/api/approvals/${createdPayload.approvalId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          version: 1,
          payload: { body: "EP 15 updated caption" },
        }),
      });
      expect(editRes.status).toBe(200);
      const edited = (await editRes.json()) as {
        approval: { version: number; frozenPayload: { body: string } };
      };
      expect(edited.approval.version).toBe(2);
      expect(edited.approval.frozenPayload.body).toBe("EP 15 updated caption");

      // 3. 签字触发云端 POST /workspaces/:id/publish
      const signRes = await app.request(`/api/approvals/${createdPayload.approvalId}/sign`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ version: 2, by: "owner" }),
      });
      expect(signRes.status).toBe(200);
      const signed = (await signRes.json()) as {
        approval: {
          status: string;
          result: { cloudApprovalId: string; targets: Array<{ postUrl?: string }> };
        };
      };
      expect(signed.approval.status).toBe("succeeded");
      expect(signed.approval.result.cloudApprovalId).toBe("apv_cloud_99");
      expect(signed.approval.result.targets[0]?.postUrl).toContain("tiktok.com");
      expect(cloudCalls[0]?.apiPath).toBe(`workspaces/${workspace.id}/approvals`);
      expect(cloudCalls[1]?.apiPath).toBe("approvals/apv_cloud_99/sign");

      // 4. GET /api/approvals/:id?refresh=1 刷新状态
      const getRes = await app.request(`/api/approvals/${createdPayload.approvalId}?refresh=1`);
      expect(getRes.status).toBe(200);
      expect(cloudCalls.some((c) => c.apiPath === "approvals/apv_cloud_99")).toBe(true);

      // 5. 单 run 防重复待签核发布卡 + withdraw_card 撤回后再创建成功
      createRun(db.sqlite, {
        id: "run_guard_1",
        workspaceId: workspace.id,
        sessionId: defaultSession.id,
        engineKind: "pi",
        prompt: "test guard",
      });
      const mcpWithRun = `/mcp/lumi/${workspace.id}?sessionId=${defaultSession.id}&runId=run_guard_1`;
      const callMcp = (name: string, args: Record<string, unknown>) =>
        app.request(mcpWithRun, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-lumi-mcp-token": "pub-secret",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name, arguments: args },
          }),
        });

      const firstCardRes = await callMcp("propose_publish", {
        platforms: ["tiktok"],
        title: "First Draft",
        body: "Draft 1",
        mediaPaths: ["https://cdn.example.com/ep15.mp4"],
      });
      const firstCardJson = (await firstCardRes.json()) as {
        result: { content: Array<{ text: string }>; isError?: boolean };
      };
      expect(firstCardJson.result.isError).toBeUndefined();
      const firstCardId = (
        JSON.parse(firstCardJson.result.content[0]?.text ?? "{}") as {
          approvalId: string;
        }
      ).approvalId;

      const dupRes = await callMcp("propose_publish", {
        platforms: ["tiktok"],
        title: "Second Draft",
        body: "Draft 2",
        mediaPaths: ["https://cdn.example.com/ep15.mp4"],
      });
      const dupJson = (await dupRes.json()) as {
        result: { content: Array<{ text: string }>; isError?: boolean };
      };
      expect(dupJson.result.isError).toBe(true);
      expect(dupJson.result.content[0]?.text).toContain("withdraw_card");

      const withdrawRes = await callMcp("withdraw_card", {
        cardId: firstCardId,
        reason: "用户要求改文案",
      });
      const withdrawJson = (await withdrawRes.json()) as {
        result: { content: Array<{ text: string }>; isError?: boolean };
      };
      expect(withdrawJson.result.isError).toBeUndefined();
      expect(withdrawJson.result.content[0]?.text).toContain("withdrawn");

      const afterWithdrawRes = await callMcp("propose_publish", {
        platforms: ["tiktok"],
        title: "Revised Draft",
        body: "Draft 2 revised",
        mediaPaths: ["https://cdn.example.com/ep15.mp4"],
      });
      const afterWithdrawJson = (await afterWithdrawRes.json()) as {
        result: { content: Array<{ text: string }>; isError?: boolean };
      };
      expect(afterWithdrawJson.result.isError).toBeUndefined();
    } finally {
      db.close();
    }
  });
});
