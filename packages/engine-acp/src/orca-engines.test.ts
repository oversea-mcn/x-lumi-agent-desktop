import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildClaudeSdkMcpServers, createClaudeUserMessageQueue } from "./claude-sdk-engine.ts";
import { buildCodexMcpConfig, parseCodexModelList } from "./codex-app-server-engine.ts";
import { buildCleanCliEnv, ensureSafeWorkspaceDir, normalizeMcpServerKey } from "./env-utils.ts";

describe("Orca-aligned runtime engines (Claude SDK / Codex app-server / env-utils)", () => {
  it("parses real codex app-server model/list response with reasoning efforts", () => {
    const models = parseCodexModelList({
      data: [
        {
          id: "gpt-6-luna",
          model: "gpt-6-luna",
          displayName: "GPT-6-Luna",
          hidden: false,
          defaultReasoningEffort: "medium",
          supportedReasoningEfforts: [
            { reasoningEffort: "low" },
            { reasoningEffort: "medium" },
            { reasoningEffort: "high" },
            { reasoningEffort: "xhigh" },
          ],
        },
        {
          id: "hidden-internal",
          hidden: true,
        },
      ],
    });
    expect(models).toHaveLength(1);
    expect(models[0]?.id).toBe("gpt-6-luna");
    expect(models[0]?.displayName).toBe("GPT-6-Luna");
    expect(models[0]?.defaultEffort).toBe("medium");
    expect(models[0]?.efforts.map((e) => e.value)).toEqual(["low", "medium", "high", "xhigh"]);
  });

  it("builds structured Codex & Claude SDK MCP configs without temp files or CLI escaping", () => {
    const servers = [
      {
        name: "lumi",
        url: "http://127.0.0.1:18700/mcp/lumi/ws_1?sessionId=ses_1",
        authToken: "tok_abc",
      },
      {
        name: "lumi-cloud",
        url: "http://127.0.0.1:18700/mcp/cloud/ws_1/lumi",
        authToken: "tok_abc",
      },
    ];

    const codexCfg = buildCodexMcpConfig(servers);
    expect(codexCfg?.lumi?.url).toBe("http://127.0.0.1:18700/mcp/lumi/ws_1?sessionId=ses_1");
    expect(codexCfg?.lumi?.http_headers["x-lumi-mcp-token"]).toBe("tok_abc");
    expect(codexCfg?.["lumi-cloud"]?.url).toBe("http://127.0.0.1:18700/mcp/cloud/ws_1/lumi");

    const claudeCfg = buildClaudeSdkMcpServers(servers);
    expect(claudeCfg?.lumi).toEqual({
      type: "http",
      url: "http://127.0.0.1:18700/mcp/lumi/ws_1?sessionId=ses_1",
      headers: { "x-lumi-mcp-token": "tok_abc" },
    });
  });

  it("delivers messages through persistent Claude SDK user message queue and closes cleanly", async () => {
    const q = createClaudeUserMessageQueue();
    const iter = q.messages[Symbol.asyncIterator]();
    q.push({
      type: "user",
      message: { role: "user", content: "hello" },
      parent_tool_use_id: null,
      session_id: "",
    });
    const first = await iter.next();
    expect(first.done).toBe(false);
    expect(first.value?.message.content).toBe("hello");

    const pendingNext = iter.next();
    q.close();
    const closed = await pendingNext;
    expect(closed.done).toBe(true);
  });

  it("scrubs nested Claude session vars & Lumi secrets and guarantees safe fallback cwd", () => {
    const orig = {
      CLAUDECODE: process.env.CLAUDECODE,
      OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY,
    };
    process.env.CLAUDECODE = "1";
    process.env.OPENROUTER_API_KEY = "sk-secret";
    try {
      const env = buildCleanCliEnv();
      expect(env.CLAUDECODE).toBeUndefined();
      expect(env.OPENROUTER_API_KEY).toBeUndefined();
      expect(env.AGY_CLI_DISABLE_AUTO_UPDATE).toBe("true");
    } finally {
      if (orig.CLAUDECODE === undefined) delete process.env.CLAUDECODE;
      else process.env.CLAUDECODE = orig.CLAUDECODE;
      if (orig.OPENROUTER_API_KEY === undefined) delete process.env.OPENROUTER_API_KEY;
      else process.env.OPENROUTER_API_KEY = orig.OPENROUTER_API_KEY;
    }

    const safeDir = ensureSafeWorkspaceDir("", "ws_fallback_test");
    expect(existsSync(safeDir)).toBe(true);
    expect(normalizeMcpServerKey("custom:my server!", "http://127.0.0.1:18700/mcp")).toMatch(
      /^custom_my_server_[a-f0-9]{6}$/,
    );
  });
});
