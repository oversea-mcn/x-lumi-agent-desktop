import { describe, expect, it } from "vitest";
import { buildNativeCliArgs, parseClaudeStreamLine, parseCodexStreamLine } from "./acp-engine.ts";
import { buildEnrichedCliPath } from "./detect.ts";

describe("native Claude Code & Codex CLI adaptation", () => {
  it("builds Claude Code args with bypassPermissions, partial streaming, model, effort, and resume", () => {
    const res = buildNativeCliArgs({
      kind: "acp-claude",
      externalSessionId: "sess_claude_1",
      model: "claude-sonnet-4-6",
      effort: "high",
    });
    expect(res.useStdin).toBe(true);
    expect(res.isJsonLines).toBe(true);
    expect(res.args).toEqual([
      "-p",
      "--output-format",
      "stream-json",
      "--verbose",
      "--include-partial-messages",
      "--permission-mode",
      "bypassPermissions",
      "--model",
      "claude-sonnet-4-6",
      "--effort",
      "high",
      "--resume",
      "sess_claude_1",
    ]);
  });

  it("builds Codex exec & resume args with --skip-git-repo-check, --full-auto, model, effort, and stdin", () => {
    const first = buildNativeCliArgs({
      kind: "acp-codex",
      model: "gpt-5.4",
      effort: "medium",
    });
    expect(first.useStdin).toBe(true);
    expect(first.args).toEqual([
      "exec",
      "--json",
      "--skip-git-repo-check",
      "--full-auto",
      "-m",
      "gpt-5.4",
      "-c",
      'model_reasoning_effort="medium"',
      "-",
    ]);

    const resume = buildNativeCliArgs({
      kind: "acp-codex",
      externalSessionId: "thr_codex_99",
      model: "default",
      effort: "xhigh",
    });
    expect(resume.args).toEqual([
      "exec",
      "resume",
      "--json",
      "--skip-git-repo-check",
      "--full-auto",
      "-c",
      'model_reasoning_effort="xhigh"',
      "thr_codex_99",
      "-",
    ]);
  });

  it("parses Claude Code partial deltas, tool lifecycle, and result usage", () => {
    expect(
      parseClaudeStreamLine(
        JSON.stringify({
          type: "stream_event",
          session_id: "c_1",
          event: { type: "content_block_delta", delta: { type: "text_delta", text: "你好" } },
        }),
      ),
    ).toEqual({ textDelta: "你好", isPartial: true, sessionId: "c_1" });

    expect(
      parseClaudeStreamLine(
        JSON.stringify({
          type: "assistant",
          session_id: "c_1",
          message: { content: [{ type: "tool_use", id: "tu_1", name: "Bash" }] },
        }),
      ),
    ).toMatchObject({ toolCallId: "tu_1", toolName: "Bash", toolStatus: "start" });

    expect(
      parseClaudeStreamLine(
        JSON.stringify({
          type: "user",
          message: { content: [{ type: "tool_result", tool_use_id: "tu_1", is_error: false }] },
        }),
      ),
    ).toMatchObject({ toolCallId: "tu_1", toolStatus: "end", toolError: false });

    expect(
      parseClaudeStreamLine(
        JSON.stringify({
          type: "result",
          session_id: "c_1",
          result: "完成",
          usage: { input_tokens: 12000, cache_read_input_tokens: 3000 },
          modelUsage: { "claude-sonnet-4-6": { contextWindow: 200000 } },
        }),
      ),
    ).toMatchObject({
      sessionId: "c_1",
      resultText: "完成",
      usageUsed: 15000,
      usageWindow: 200000,
    });
  });

  it("parses Codex thread.started, reasoning, command execution, agent_message, and usage", () => {
    expect(
      parseCodexStreamLine(JSON.stringify({ type: "thread.started", thread_id: "thr_1" })),
    ).toEqual({ sessionId: "thr_1" });

    expect(
      parseCodexStreamLine(
        JSON.stringify({
          type: "item.started",
          item: { id: "it_1", type: "command_execution", command: "ls -la" },
        }),
      ),
    ).toEqual({ toolCallId: "it_1", toolName: "ls -la", toolStatus: "start" });

    expect(
      parseCodexStreamLine(
        JSON.stringify({
          type: "item.completed",
          item: { id: "it_1", type: "command_execution", command: "ls -la", exit_code: 0 },
        }),
      ),
    ).toEqual({
      toolCallId: "it_1",
      toolName: "ls -la",
      toolStatus: "end",
      toolError: false,
      toolSummary: "已完成",
    });

    expect(
      parseCodexStreamLine(
        JSON.stringify({
          type: "item.completed",
          item: { id: "it_2", type: "reasoning", text: "检查素材目录" },
        }),
      ),
    ).toEqual({ thinkingDelta: "检查素材目录", isPartial: true });

    expect(
      parseCodexStreamLine(
        JSON.stringify({
          type: "item.completed",
          item: { id: "it_3", type: "agent_message", text: "已整理好 3 条脚本" },
        }),
      ),
    ).toEqual({ textDelta: "已整理好 3 条脚本", isPartial: true });

    expect(
      parseCodexStreamLine(
        JSON.stringify({
          type: "turn.completed",
          usage: { input_tokens: 8000, output_tokens: 1200 },
        }),
      ),
    ).toEqual({ usageUsed: 9200, usageWindow: 258000 });
  });

  it("enriches POSIX PATH with binary directory and deduplicates entries", () => {
    const path = buildEnrichedCliPath("/usr/bin:/bin", "/opt/homebrew/bin/claude", "darwin");
    expect(path.startsWith("/opt/homebrew/bin:")).toBe(true);
    expect(path.split(":").filter((p) => p === "/usr/bin")).toHaveLength(1);
  });
});
