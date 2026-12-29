import type { AgentTool, AgentToolResult } from "@earendil-works/pi-agent-core";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

export interface McpServerMount {
  name: string;
  url: string;
  headers?: Record<string, string>;
}

export interface BridgedMcpSession {
  tools: AgentTool[];
  close(): Promise<void>;
}

/**
 * 极简 MCP → Pi AgentTool 桥接器：
 * 连接外部 HTTP MCP Server（如本地浏览器 MCP、LumiPath MCP、自定义 MCP），
 * 将其工具动态转为 Pi AgentTool，并在回合结束后安全关闭连接。
 */
export async function connectMcpServersAsPiTools(
  mounts: readonly McpServerMount[],
): Promise<BridgedMcpSession> {
  const clients: Client[] = [];
  const tools: AgentTool[] = [];

  for (const mount of mounts) {
    const client = new Client({
      name: "lumi-desktop-pi-bridge",
      version: "0.1.0",
    });
    const transport = new StreamableHTTPClientTransport(new URL(mount.url), {
      requestInit: mount.headers ? { headers: mount.headers } : undefined,
    });
    await client.connect(transport);
    clients.push(client);

    const listed = await client.listTools();
    for (const mcpTool of listed.tools) {
      const fullName = `mcp__${mount.name}__${mcpTool.name}`;
      tools.push({
        name: fullName,
        label: `${mount.name}:${mcpTool.name}`,
        description: mcpTool.description ?? `MCP 工具 ${mcpTool.name}`,
        parameters: (mcpTool.inputSchema ?? { type: "object", properties: {} }) as object,
        execute: async (_callId, params): Promise<AgentToolResult> => {
          const result = await client.callTool({
            name: mcpTool.name,
            arguments: (params ?? {}) as Record<string, unknown>,
          });
          const rawContent = Array.isArray(result.content) ? result.content : [];
          const textParts = rawContent
            .filter(
              (c): c is { type: "text"; text: string } =>
                typeof c === "object" && c !== null && "type" in c && c.type === "text",
            )
            .map((c) => ({ type: "text" as const, text: c.text }));
          return {
            content:
              textParts.length > 0
                ? textParts
                : [{ type: "text", text: JSON.stringify(result.content ?? {}) }],
            details: { server: mount.name, tool: mcpTool.name },
            isError: Boolean(result.isError),
          };
        },
      });
    }
  }

  return {
    tools,
    close: async () => {
      await Promise.allSettled(clients.map((c) => c.close()));
    },
  };
}
