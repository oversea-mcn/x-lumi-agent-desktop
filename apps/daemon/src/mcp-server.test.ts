import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "@lumi-desktop/db";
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
});
