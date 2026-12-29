/**
 * 把一回合里 Agent SDK 吐出的消息(runner 原样转发)折成 assistant-ui 的一条助手消息。
 *
 * SDK 消息:
 * - assistant:message.content 里是 text / thinking / tool_use 块;
 * - user:回合里的 user 消息只装工具结果(tool_result 块),按 tool_use_id 挂回对应的工具调用;
 * - result:回合结束,subtype 不是 success 就是出错了;
 * - system 等:不显示。
 * 不认识的形状一律跳过,不让一条怪消息把整个回合的显示弄坏(沙箱发来的不可信)。
 */

import type { RunCard } from "./api";

type JsonObject = { readonly [key: string]: unknown };
interface TextMessagePart {
  readonly type: "text";
  readonly text: string;
}
interface ReasoningMessagePart {
  readonly type: "reasoning";
  readonly text: string;
}
interface ToolCallMessagePart {
  readonly type: "tool-call";
  readonly toolCallId: string;
  readonly toolName: string;
  readonly args: JsonObject;
  readonly argsText: string;
  readonly result?: unknown;
  readonly isError?: boolean;
}

/** 控制面推送的卡片事件在助手消息流里的专用工具名,由 AssetCardPart 独立渲染(不走 ToolFallback)。 */
export const CARD_TOOL_NAME = "__lumi_card__";

const SAFE_ASSET_ID = /^[A-Za-z0-9_-]{1,128}$/;
const SAFE_DOWNLOAD_PATH = /^\/api\/assets\/[A-Za-z0-9_-]{1,128}\/file$/;

function isSafeMediaUrl(raw: unknown): raw is string {
  if (typeof raw !== "string" || !raw) return false;
  if (SAFE_DOWNLOAD_PATH.test(raw)) return true;
  try {
    const u = new URL(raw);
    return u.protocol === "https:";
  } catch {
    return false;
  }
}

function asPositiveNumber(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined;
}

/** 运行时严格校验卡片载荷,拒绝非法协议/路径或畸形字段。 */
export function parseSafeRunCard(raw: unknown): RunCard | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;

  if (r.kind === "setup") {
    if (
      typeof r.setupId !== "string" ||
      !SAFE_ASSET_ID.test(r.setupId) ||
      typeof r.title !== "string" ||
      !r.title.trim()
    ) {
      return null;
    }
    const RESERVED_ENV_KEYS = new Set([
      "PATH",
      "HOME",
      "USER",
      "SHELL",
      "PWD",
      "TMPDIR",
      "NODE_ENV",
      "CLAUDE_CONFIG_DIR",
      "CLAUDE_CODE_MAX_CONTEXT_TOKENS",
      "ANTHROPIC_API_KEY",
      "ANTHROPIC_BASE_URL",
      "HTTP_PROXY",
      "HTTPS_PROXY",
      "NO_PROXY",
      "LD_PRELOAD",
      "LD_LIBRARY_PATH",
      "NODE_OPTIONS",
      "PYTHONPATH",
    ]);
    const RESERVED_MCP_SLUGS = new Set([
      "lumi",
      "workbench",
      "tasks",
      "ads",
      "meta",
      "tiktok",
      "system",
      "internal",
    ]);
    const envVars: Array<{
      key: string;
      label?: string;
      description?: string;
      isSecret?: boolean;
      required?: boolean;
    }> = [];
    const seenEnvKeys = new Set<string>();
    if (Array.isArray(r.envVars)) {
      for (const rawItem of r.envVars.slice(0, 20)) {
        if (!rawItem || typeof rawItem !== "object") continue;
        const e = rawItem as Record<string, unknown>;
        if (
          typeof e.key !== "string" ||
          !/^[A-Z][A-Z0-9_]{0,63}$/.test(e.key) ||
          e.key.startsWith("LUMI_") ||
          RESERVED_ENV_KEYS.has(e.key) ||
          seenEnvKeys.has(e.key)
        ) {
          continue;
        }
        seenEnvKeys.add(e.key);
        envVars.push({
          key: e.key,
          ...(typeof e.label === "string" && e.label.trim()
            ? { label: e.label.trim().slice(0, 80) }
            : {}),
          ...(typeof e.description === "string" && e.description.trim()
            ? { description: e.description.trim().slice(0, 200) }
            : {}),
          isSecret: typeof e.isSecret === "boolean" ? e.isSecret : true,
          required: typeof e.required === "boolean" ? e.required : true,
        });
      }
    }
    const mcpServers: Array<{
      slug: string;
      name: string;
      url: string;
      transport: "http" | "sse";
      authType: "none" | "headers" | "oauth";
      description?: string;
    }> = [];
    const seenSlugs = new Set<string>();
    if (Array.isArray(r.mcpServers)) {
      for (const rawItem of r.mcpServers.slice(0, 5)) {
        if (!rawItem || typeof rawItem !== "object") continue;
        const m = rawItem as Record<string, unknown>;
        if (
          typeof m.slug !== "string" ||
          !/^[a-z][a-z0-9_-]{1,31}$/.test(m.slug) ||
          RESERVED_MCP_SLUGS.has(m.slug) ||
          seenSlugs.has(m.slug) ||
          typeof m.name !== "string" ||
          !m.name.trim() ||
          typeof m.url !== "string"
        ) {
          continue;
        }
        if (m.authType !== "oauth" && m.authType !== "headers" && m.authType !== "none") {
          continue;
        }
        let parsedUrl: URL;
        try {
          parsedUrl = new URL(m.url);
        } catch {
          continue;
        }
        if (
          parsedUrl.protocol !== "https:" ||
          !parsedUrl.hostname ||
          parsedUrl.username ||
          parsedUrl.password
        ) {
          continue;
        }
        seenSlugs.add(m.slug);
        mcpServers.push({
          slug: m.slug,
          name: m.name.trim().slice(0, 80),
          url: parsedUrl.toString().slice(0, 500),
          transport: m.transport === "sse" ? "sse" : "http",
          authType: m.authType,
          ...(typeof m.description === "string" && m.description.trim()
            ? { description: m.description.trim().slice(0, 200) }
            : {}),
        });
      }
    }
    if (envVars.length === 0 && mcpServers.length === 0) return null;
    return {
      kind: "setup",
      setupId: r.setupId,
      title: r.title.trim().slice(0, 120),
      ...(typeof r.description === "string" && r.description.trim()
        ? { description: r.description.trim().slice(0, 400) }
        : {}),
      envVars,
      mcpServers,
    };
  }

  if (r.kind === "media_task") {
    if (
      typeof r.taskId !== "string" ||
      !SAFE_ASSET_ID.test(r.taskId) ||
      typeof r.title !== "string" ||
      !r.title.trim() ||
      typeof r.operation !== "string" ||
      !r.operation.trim()
    ) {
      return null;
    }
    return {
      kind: "media_task",
      taskId: r.taskId,
      title: r.title.trim().slice(0, 200),
      operation: r.operation.trim().slice(0, 64),
    };
  }

  if (r.kind === "approval") {
    if (typeof r.approvalId !== "string" || !SAFE_ASSET_ID.test(r.approvalId)) return null;
    if (
      r.approvalKind !== "publish" &&
      r.approvalKind !== "reply" &&
      r.approvalKind !== "config" &&
      r.approvalKind !== "kb_append"
    ) {
      return null;
    }
    return {
      kind: "approval",
      approvalId: r.approvalId,
      approvalKind: r.approvalKind,
      ...(typeof r.title === "string" && r.title ? { title: r.title } : {}),
    };
  }

  if (r.kind === "private_dm_actions") {
    if (
      typeof r.workspaceId !== "string" ||
      !SAFE_ASSET_ID.test(r.workspaceId) ||
      !Array.isArray(r.messageIds)
    ) {
      return null;
    }
    const messageIds = Array.from(
      new Set(
        r.messageIds
          .filter((m): m is string => typeof m === "string" && SAFE_ASSET_ID.test(m))
          .slice(0, 50),
      ),
    );
    if (messageIds.length === 0) return null;
    return {
      kind: "private_dm_actions",
      workspaceId: r.workspaceId,
      messageIds,
      ...(typeof r.title === "string" && r.title.trim() ? { title: r.title.trim() } : {}),
    };
  }

  if (typeof r.assetId !== "string" || !SAFE_ASSET_ID.test(r.assetId)) return null;

  if (r.kind === "image_preview") {
    if (typeof r.name !== "string" || !r.name || !isSafeMediaUrl(r.url)) return null;
    const rawTags = Array.isArray(r.tags)
      ? r.tags.filter((t): t is string => typeof t === "string")
      : [];
    const tags = Array.from(new Set(rawTags.map((t) => t.trim()).filter(Boolean)));
    return {
      kind: "image_preview",
      assetId: r.assetId,
      name: r.name,
      url: r.url,
      tags,
      width: asPositiveNumber(r.width),
      height: asPositiveNumber(r.height),
    };
  }

  if (r.kind === "video_player") {
    if (typeof r.name !== "string" || !r.name || !isSafeMediaUrl(r.url)) return null;
    return {
      kind: "video_player",
      assetId: r.assetId,
      name: r.name,
      url: r.url,
      durationSec: asPositiveNumber(r.durationSec),
    };
  }

  if (r.kind === "file_delivery") {
    if (typeof r.filename !== "string" || !r.filename) return null;
    if (typeof r.downloadPath !== "string" || !SAFE_DOWNLOAD_PATH.test(r.downloadPath)) return null;
    const mimeType = typeof r.mimeType === "string" ? r.mimeType : "";
    return {
      kind: "file_delivery",
      assetId: r.assetId,
      filename: r.filename,
      downloadPath: r.downloadPath,
      mimeType,
      bytes: asPositiveNumber(r.bytes),
    };
  }

  return null;
}

export type StreamItem =
  | { kind: "sdk"; msg: unknown }
  | { kind: "card"; card: RunCard; id?: string };

export type Part = TextMessagePart | ReasoningMessagePart | ToolCallMessagePart;

export interface Folded {
  parts: Part[];
  /** result 消息带的失败说明;没有就是 null。 */
  error: string | null;
  /** 运行中工具的单步实时耗时(秒),按 toolCallId 索引。 */
  toolProgress?: Record<string, number>;
}

type Block = Record<string, unknown>;

function blocks(msg: Block): Block[] {
  const inner = msg.message as { content?: unknown } | undefined;
  const content = inner?.content;
  if (typeof content === "string") return [{ type: "text", text: content }];
  return Array.isArray(content)
    ? (content.filter((b) => b && typeof b === "object") as Block[])
    : [];
}

function toolResultText(content: unknown): unknown {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    const texts = content
      .map((c) =>
        c && typeof c === "object" && (c as Block).type === "text" ? (c as Block).text : null,
      )
      .filter((t): t is string => typeof t === "string");
    if (texts.length === content.length) return texts.join("\n");
  }
  return content;
}

export function foldSdkMessages(messages: readonly unknown[]): Folded {
  return foldRunStream(messages.map((msg) => ({ kind: "sdk" as const, msg })));
}

export interface RunStreamFolder {
  /** 增量追加单条流事件;仅当可见 parts 或 error 发生变化时返回 true(忽略 thinking_tokens 等噪声)。 */
  push(item: StreamItem): boolean;
  /** 返回当前快照(浅拷贝 parts 数组供 React 渲染)。 */
  snapshot(): Folded;
  /** 终态收敛:把尚未收到结果的开放工具调用标为「步骤未完成」,防止异常中断后一直转圈。 */
  finalize(): Folded;
}

/**
 * 增量折叠器(O(1) 单步更新):支持从服务端 activeRunSnapshot.parts 预热初始状态,
 * 避免每收到一条 SSE 事件都从头 O(N) 重跑 foldRunStream 导致长回合刷新卡顿。
 */
export function createRunStreamFolder(initialParts?: readonly Part[]): RunStreamFolder {
  const parts: Part[] = initialParts ? [...initialParts] : [];
  const tools = new Map<string, number>();
  const toolProgress = new Map<string, number>();
  let streamingTextIdx: number | null = null;
  let error: string | null = null;
  let cardSeq = parts.length;
  let publishApprovalIdx: number | null = null;

  const removeStreamingPlaceholder = () => {
    if (streamingTextIdx === null) return;
    const removedIdx = streamingTextIdx;
    streamingTextIdx = null;
    parts.splice(removedIdx, 1);
    for (const [id, idx] of tools) {
      if (idx > removedIdx) tools.set(id, idx - 1);
    }
    if (publishApprovalIdx !== null && publishApprovalIdx > removedIdx) {
      publishApprovalIdx -= 1;
    }
  };

  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (p?.type !== "tool-call") continue;
    if (p.toolName === CARD_TOOL_NAME) {
      const a = p.args as { kind?: unknown; approvalKind?: unknown } | undefined;
      if (a?.kind === "approval" && a?.approvalKind === "publish") {
        publishApprovalIdx = i;
      }
    } else if (p.result === undefined) {
      tools.set(p.toolCallId, i);
    }
  }

  const push = (item: StreamItem): boolean => {
    if (item.kind === "card") {
      const safeCard = parseSafeRunCard(item.card);
      if (!safeCard) return false;
      const args = safeCard as unknown as JsonObject;
      const isPublishApproval = safeCard.kind === "approval" && safeCard.approvalKind === "publish";
      if (isPublishApproval && publishApprovalIdx !== null) {
        const existing = parts[publishApprovalIdx];
        const prevId =
          existing && existing.type === "tool-call"
            ? existing.toolCallId
            : (item.id ?? `card_${++cardSeq}`);
        parts[publishApprovalIdx] = {
          type: "tool-call",
          toolCallId: prevId,
          toolName: CARD_TOOL_NAME,
          args,
          argsText: JSON.stringify(args),
          result: { ok: true },
        };
        return true;
      }
      const nextIdx = parts.length;
      parts.push({
        type: "tool-call",
        toolCallId: item.id ?? `card_${++cardSeq}`,
        toolName: CARD_TOOL_NAME,
        args,
        argsText: JSON.stringify(args),
        result: { ok: true },
      });
      if (isPublishApproval) {
        publishApprovalIdx = nextIdx;
      }
      return true;
    }

    const raw = item.msg;
    if (!raw || typeof raw !== "object") return false;
    const msg = raw as Block;
    let changed = false;

    if (msg.type === "stream_event") {
      const event = msg.event as Block | undefined;
      const delta = event?.delta as Block | undefined;
      if (
        event?.type === "content_block_delta" &&
        delta?.type === "text_delta" &&
        typeof delta.text === "string" &&
        delta.text.length > 0
      ) {
        if (streamingTextIdx === null) {
          streamingTextIdx = parts.length;
          parts.push({ type: "text", text: delta.text });
        } else {
          const prev = parts[streamingTextIdx];
          if (prev?.type === "text") {
            parts[streamingTextIdx] = { type: "text", text: prev.text + delta.text };
          } else {
            streamingTextIdx = parts.length;
            parts.push({ type: "text", text: delta.text });
          }
        }
        changed = true;
      }
    } else if (msg.type === "tool_progress") {
      const toolUseId = typeof msg.tool_use_id === "string" ? msg.tool_use_id : "";
      const elapsed =
        typeof msg.elapsed_time_seconds === "number" && Number.isFinite(msg.elapsed_time_seconds)
          ? Math.max(0, Math.floor(msg.elapsed_time_seconds))
          : null;
      if (toolUseId && elapsed !== null && toolProgress.get(toolUseId) !== elapsed) {
        toolProgress.set(toolUseId, elapsed);
        changed = true;
      }
    } else if (msg.type === "assistant") {
      // 完整 assistant 到达前先移除临时流式占位块，保证 thinking 排在 text 前时不重复且顺序与服务端一致
      if (streamingTextIdx !== null) {
        removeStreamingPlaceholder();
        changed = true;
      }
      for (const b of blocks(msg)) {
        if (b.type === "text" && typeof b.text === "string" && b.text) {
          parts.push({ type: "text", text: b.text });
          changed = true;
        } else if (b.type === "thinking" && typeof b.thinking === "string" && b.thinking) {
          parts.push({ type: "reasoning", text: b.thinking });
          changed = true;
        } else if (b.type === "tool_use" && typeof b.id === "string") {
          // 来自 JSON(经网关落进事件流),本来就是 JSON 值;禁止不可信沙箱占用控制面卡片保留名
          const rawName = typeof b.name === "string" ? b.name : "tool";
          const toolName = rawName === CARD_TOOL_NAME ? "tool" : rawName;
          const args = (b.input && typeof b.input === "object" ? b.input : {}) as JsonObject;
          tools.set(b.id, parts.length);
          parts.push({
            type: "tool-call",
            toolCallId: b.id,
            toolName,
            args,
            argsText: JSON.stringify(args),
          });
          changed = true;
        }
      }
    } else if (msg.type === "user") {
      streamingTextIdx = null;
      for (const b of blocks(msg)) {
        if (b.type !== "tool_result" || typeof b.tool_use_id !== "string") continue;
        toolProgress.delete(b.tool_use_id);
        const at = tools.get(b.tool_use_id);
        const call = at === undefined ? undefined : parts[at];
        if (call?.type !== "tool-call") continue;
        parts[at as number] = {
          ...call,
          result: toolResultText(b.content),
          isError: b.is_error === true,
        };
        tools.delete(b.tool_use_id);
        changed = true;
      }
    } else if (msg.type === "result" && msg.subtype !== "success") {
      streamingTextIdx = null;
      error = "这一回合没跑完";
      changed = true;
    }
    return changed;
  };

  /** 回合进入终态时调用：将仍未收到结果的开放工具调用收敛为「步骤未完成」，避免页面一直转圈。 */
  const finalize = (): Folded => {
    streamingTextIdx = null;
    toolProgress.clear();
    if (tools.size > 0) {
      for (const [, at] of tools) {
        const call = parts[at];
        if (call?.type === "tool-call" && call.result === undefined) {
          parts[at] = { ...call, result: "步骤未完成", isError: true };
        }
      }
      tools.clear();
    }
    return { parts: [...parts], error };
  };

  return {
    push,
    snapshot: () =>
      toolProgress.size > 0
        ? { parts: [...parts], error, toolProgress: Object.fromEntries(toolProgress) }
        : { parts: [...parts], error },
    finalize,
  };
}

export function foldRunStream(items: readonly StreamItem[]): Folded {
  const folder = createRunStreamFolder();
  for (const item of items) folder.push(item);
  return folder.snapshot();
}
