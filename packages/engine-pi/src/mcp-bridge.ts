import type { AgentTool, AgentToolResult } from "@earendil-works/pi-agent-core";
import type { McpHttpServerConfig } from "@lumi-desktop/engine-core";
import type { TSchema } from "@sinclair/typebox";

interface McpToolDescriptor {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

async function mcpJsonRpc(
  server: McpHttpServerConfig,
  method: string,
  params: Record<string, unknown>,
  sessionId?: string | null,
  id?: number,
): Promise<{ result?: unknown; error?: { message?: string }; sessionId?: string | null }> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    "x-lumi-mcp-token": server.authToken,
  };
  if (sessionId) headers["mcp-session-id"] = sessionId;

  const body =
    id === undefined ? { jsonrpc: "2.0", method, params } : { jsonrpc: "2.0", id, method, params };

  const res = await fetch(server.url, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  const nextSid = res.headers.get("mcp-session-id") ?? sessionId ?? null;
  if (res.status === 202 || !res.ok) {
    if (!res.ok) {
      throw new Error(`MCP ${server.name} HTTP ${res.status}`);
    }
    return { sessionId: nextSid };
  }

  const ct = (res.headers.get("content-type") ?? "").toLowerCase();
  const raw = await res.text();
  if (ct.includes("text/event-stream")) {
    const dataLines = raw
      .split(/\r?\n/)
      .filter((l) => l.startsWith("data:"))
      .map((l) => l.slice(5).trim())
      .filter(Boolean);
    for (let i = dataLines.length - 1; i >= 0; i -= 1) {
      try {
        const parsed = JSON.parse(dataLines[i] ?? "") as {
          result?: unknown;
          error?: { message?: string };
        };
        if (parsed.result !== undefined || parsed.error !== undefined) {
          return { ...parsed, sessionId: nextSid };
        }
      } catch {
        // 继续找上一条 JSON-RPC 消息
      }
    }
    return { sessionId: nextSid };
  }

  const parsed = JSON.parse(raw) as { result?: unknown; error?: { message?: string } };
  return { ...parsed, sessionId: nextSid };
}

/**
 * 为内置 Pi 引擎动态加载 Streamable HTTP MCP 工具（对齐外部 CLI 引擎的 MCP 挂载能力）。
 * 跳过已有同名本地工具（如 `lumi` 本地工具），仅补充不重名的工具（如云端社媒/生图/广告/自定义 MCP）。
 */
export async function loadPiMcpTools(
  mcpServers: McpHttpServerConfig[] | undefined,
  existingToolNames: ReadonlySet<string>,
): Promise<AgentTool[]> {
  if (!mcpServers || mcpServers.length === 0) return [];
  const tools: AgentTool[] = [];
  const seen = new Set(existingToolNames);

  await Promise.all(
    mcpServers.map(async (server) => {
      try {
        const init = await mcpJsonRpc(
          server,
          "initialize",
          {
            protocolVersion: "2025-03-26",
            capabilities: {},
            clientInfo: { name: "lumi-desktop-pi", version: "0.1.0" },
          },
          null,
          1,
        );
        const sid = init.sessionId ?? null;
        await mcpJsonRpc(server, "notifications/initialized", {}, sid).catch(() => undefined);

        const listed = await mcpJsonRpc(server, "tools/list", {}, sid, 2);
        const rawTools =
          typeof listed.result === "object" &&
          listed.result !== null &&
          Array.isArray((listed.result as { tools?: unknown }).tools)
            ? (listed.result as { tools: McpToolDescriptor[] }).tools
            : [];

        let callSeq = 10;
        for (const t of rawTools) {
          if (!t?.name) continue;
          const toolName = seen.has(t.name) ? `${server.name}__${t.name}` : t.name;
          if (seen.has(toolName)) continue;
          seen.add(toolName);

          const schema = (t.inputSchema && typeof t.inputSchema === "object"
            ? t.inputSchema
            : { type: "object", properties: {} }) as unknown as TSchema;

          tools.push({
            name: toolName,
            label: t.name,
            description: t.description || `调用 ${server.name} 的 ${t.name} 工具`,
            parameters: schema,
            execute: async (
              _toolCallId: string,
              params: unknown,
            ): Promise<AgentToolResult<unknown>> => {
              const res = await mcpJsonRpc(
                server,
                "tools/call",
                {
                  name: t.name,
                  arguments:
                    typeof params === "object" && params !== null
                      ? (params as Record<string, unknown>)
                      : {},
                },
                sid,
                callSeq++,
              );
              if (res.error) {
                throw new Error(res.error.message ?? `MCP 工具 ${t.name} 执行失败`);
              }
              const resultObj = res.result as {
                content?: Array<{ type?: string; text?: string }>;
                isError?: boolean;
              } | null;
              const texts = Array.isArray(resultObj?.content)
                ? resultObj.content
                    .filter((c) => c?.type === "text" && typeof c.text === "string")
                    .map((c) => c.text as string)
                : [JSON.stringify(res.result ?? {})];
              const joined = texts.join("\n") || "{}";
              if (resultObj?.isError) {
                throw new Error(joined);
              }
              return {
                content: [{ type: "text", text: joined }],
                details: { mcpServer: server.name, mcpTool: t.name },
              };
            },
          });
        }
      } catch {
        // 单个 MCP 不可达时不阻塞整个 Pi 回合
      }
    }),
  );

  return tools;
}
