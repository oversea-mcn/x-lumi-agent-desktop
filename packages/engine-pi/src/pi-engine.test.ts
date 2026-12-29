import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentMessage, StreamFn } from "@earendil-works/pi-agent-core";
import { type AssistantMessage, createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { LumiRunEvent } from "@lumi-desktop/shared";
import { afterEach, describe, expect, it } from "vitest";
import { pruneOldMediaContext } from "./context-prune.ts";
import { PiLumiEngine } from "./pi-engine.ts";

function makeAssistantBase(modelId: string): AssistantMessage {
  return {
    role: "assistant",
    content: [],
    api: "openai-completions",
    provider: "openrouter",
    model: modelId,
    usage: {
      input: 10,
      output: 5,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 15,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "stop",
    timestamp: Date.now(),
  };
}

describe("engine-pi", () => {
  const temps: string[] = [];

  afterEach(() => {
    for (const d of temps.splice(0)) {
      rmSync(d, { recursive: true, force: true });
    }
  });

  it("prunes images from older messages while preserving recent image turns", () => {
    const msgs: AgentMessage[] = [
      {
        role: "user",
        content: [
          { type: "text", text: "frame 1" },
          { type: "image", mimeType: "image/jpeg", data: "AAA" },
        ],
        timestamp: 1,
      },
      {
        role: "user",
        content: [
          { type: "text", text: "frame 2" },
          { type: "image", mimeType: "image/jpeg", data: "BBB" },
        ],
        timestamp: 2,
      },
      {
        role: "user",
        content: [
          { type: "text", text: "frame 3" },
          { type: "image", mimeType: "image/png", data: "CCC" },
        ],
        timestamp: 3,
      },
    ];

    const pruned = pruneOldMediaContext(msgs, 1);
    const first = pruned[0];
    const third = pruned[2];
    expect(first && "content" in first && Array.isArray(first.content)).toBe(true);
    if (first && "content" in first && Array.isArray(first.content)) {
      expect(first.content[1]?.type).toBe("text");
    }
    if (third && "content" in third && Array.isArray(third.content)) {
      expect(third.content[1]?.type).toBe("image");
    }
  });

  it("intercepts propose_publish via beforeToolCall, creates approval card, and stops turn", async () => {
    const wsDir = mkdtempSync(join(tmpdir(), "lumi-pi-ws-"));
    temps.push(wsDir);
    writeFileSync(join(wsDir, "clip.mp4"), "demo");

    let callIndex = 0;
    const mockStreamFn: StreamFn = (model) => {
      const stream = createAssistantMessageEventStream();
      queueMicrotask(() => {
        callIndex++;
        if (callIndex === 1) {
          const msg: AssistantMessage = {
            ...makeAssistantBase(model.id),
            stopReason: "toolUse",
            content: [
              {
                type: "toolCall",
                id: "tc_1",
                name: "propose_publish",
                arguments: {
                  platforms: ["tiktok"],
                  title: "新品开箱 15 秒",
                  caption: "高光实测",
                  mediaPaths: ["clip.mp4"],
                },
              },
            ],
          };
          stream.push({ type: "start", partial: msg });
          stream.push({ type: "done", reason: "toolUse", message: msg });
          stream.end();
        } else {
          const msg: AssistantMessage = {
            ...makeAssistantBase(model.id),
            stopReason: "stop",
            content: [{ type: "text", text: "不应该再次进入模型调用" }],
          };
          stream.push({ type: "start", partial: msg });
          stream.push({ type: "done", reason: "stop", message: msg });
          stream.end();
        }
      });
      return stream;
    };

    const engine = new PiLumiEngine({ streamFn: mockStreamFn });
    const events: LumiRunEvent[] = [];
    const createdCards: Array<{ summary: string }> = [];

    const result = await engine.runTurn({
      runId: "run_test1",
      workspaceId: "ws_1",
      sessionId: "ses_1",
      workspaceDir: wsDir,
      extraMountDirs: [],
      prompt: "把 clip.mp4 准备发布到 TikTok",
      history: [],
      model: { provider: "openrouter", modelId: "deepseek/deepseek-v3.2" },
      systemPrompt: "你是 Lumi 社媒运营助手",
      secrets: { getProviderApiKey: () => "sk-fake" },
      approvals: {
        createPublishApproval: async (input) => {
          createdCards.push({ summary: input.summary });
          return {
            approvalId: "apr_mock1",
            kind: "social_publish",
            summary: input.summary,
          };
        },
      },
      abortSignal: new AbortController().signal,
      onEvent: (ev) => events.push(ev),
    });

    expect(result.status).toBe("waiting_approval");
    expect(callIndex).toBe(1);
    expect(createdCards).toHaveLength(1);
    expect(events.some((e) => e.type === "approval_created" && e.approvalId === "apr_mock1")).toBe(
      true,
    );
  });
});
