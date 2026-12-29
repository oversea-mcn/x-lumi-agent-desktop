import { assetsApi, type RunCard, type TaskItem } from "@/lib/api";
import { CARD_TOOL_NAME, parseSafeRunCard } from "@/lib/sdk-messages";

export interface MessagePartLike {
  readonly type: string;
  readonly text?: string;
  readonly toolCallId?: string;
  readonly toolName?: string;
  readonly args?: unknown;
  readonly result?: unknown;
}

export interface DeferredCardPart {
  readonly toolCallId: string;
  readonly args: unknown;
}

export interface ParsedDeferredCard {
  readonly toolCallId: string;
  readonly card: RunCard;
}

export interface PartitionedDeferredCards {
  /** 图片、视频、文件、运行中媒体任务等底部横向展示区。 */
  readonly compact: ParsedDeferredCard[];
  /** 发布签核卡(底部全宽独立展示)。 */
  readonly approvals: ParsedDeferredCard[];
  /** 本条消息已直接下发的成品素材 ID 集合(用于过滤异步任务完成后重复出卡)。 */
  readonly assetIds: ReadonlySet<string>;
}

export type MediaTaskDisplayMode = "hidden" | "running" | "asset";

export interface ThoughtStepSummary {
  readonly toolCount: number;
  readonly reasoningCount: number;
  readonly activeToolName: string | null;
}

/**
 * 提取本条助手消息需要在正文下方统一展示的控制面卡片。
 * 无论回合是否仍在运行，只要控制面已下发卡片就实时提取并统一展示在底部交付区，
 * 避免二维码/预览图/配置卡/签核卡在回合收尾前被藏住。
 */
export function collectDeferredCards(
  parts: readonly MessagePartLike[],
  _messageRunning = false,
): DeferredCardPart[] {
  const cards: DeferredCardPart[] = [];
  const seenKeys = new Set<string>();
  for (let i = 0; i < parts.length; i += 1) {
    const p = parts[i];
    if (p?.type === "tool-call" && p.toolName === CARD_TOOL_NAME) {
      const base = p.toolCallId || `deferred_card_${i}`;
      const toolCallId = seenKeys.has(base) ? `${base}_${i}` : base;
      seenKeys.add(toolCallId);
      cards.push({
        toolCallId,
        args: p.args,
      });
    }
  }
  return cards;
}

/**
 * 判断是否需要在正文/卡片下方显示独立的运行态尾部提示：
 * - 回合已结束或尚无内容(由 indicator 展示)时返回 false；
 * - 最后一条非卡片块是思考或工具调用(由 ChainOfThought 展示)时返回 false；
 * - 仅当正文已输出但整个回合尚未结束时返回 true，替代原本误导性的文本末尾黑点。
 */
export function shouldShowTrailingRunningHint(
  parts: readonly MessagePartLike[],
  messageRunning: boolean,
): boolean {
  if (!messageRunning || parts.length === 0) return false;
  for (let i = parts.length - 1; i >= 0; i -= 1) {
    const p = parts[i];
    if (!p) continue;
    if (p.type === "tool-call" && p.toolName === CARD_TOOL_NAME) continue;
    return p.type === "text";
  }
  return false;
}

function upsertByKey(
  list: ParsedDeferredCard[],
  indexByKey: Map<string, number>,
  dedupKey: string,
  entry: ParsedDeferredCard,
): void {
  const existingIdx = indexByKey.get(dedupKey);
  if (existingIdx !== undefined) {
    const prev = list[existingIdx];
    list[existingIdx] = {
      toolCallId: prev?.toolCallId ?? entry.toolCallId,
      card: entry.card,
    };
    return;
  }
  indexByKey.set(dedupKey, list.length);
  list.push(entry);
}

/** 将底部卡片拆分为横向紧凑区与全宽签核区,按 assetId / taskId / approvalId 去重保留最新卡片,同时过滤无效卡片。 */
export function partitionDeferredCards(
  parts: readonly MessagePartLike[],
  messageRunning: boolean,
): PartitionedDeferredCards {
  const rawCards = collectDeferredCards(parts, messageRunning);
  const compact: ParsedDeferredCard[] = [];
  const approvals: ParsedDeferredCard[] = [];
  const assetIds = new Set<string>();
  const compactIdx = new Map<string, number>();
  const approvalIdx = new Map<string, number>();

  for (const item of rawCards) {
    const parsed = parseSafeRunCard(item.args);
    if (!parsed) continue;
    if (parsed.kind === "approval") {
      if (parsed.approvalKind === "publish") {
        upsertByKey(approvals, approvalIdx, `approval:${parsed.approvalId}`, {
          toolCallId: item.toolCallId,
          card: parsed,
        });
      }
      continue;
    }
    if (parsed.kind === "setup") {
      upsertByKey(approvals, approvalIdx, `setup:${parsed.setupId}`, {
        toolCallId: item.toolCallId,
        card: parsed,
      });
      continue;
    }
    if (parsed.kind === "private_dm_actions") {
      upsertByKey(approvals, approvalIdx, `private_dm:${parsed.workspaceId}`, {
        toolCallId: item.toolCallId,
        card: parsed,
      });
      continue;
    }
    if (parsed.kind === "media_task") {
      upsertByKey(compact, compactIdx, `task:${parsed.taskId}`, {
        toolCallId: item.toolCallId,
        card: parsed,
      });
      continue;
    }
    assetIds.add(parsed.assetId);
    upsertByKey(compact, compactIdx, `asset:${parsed.assetId}`, {
      toolCallId: item.toolCallId,
      card: parsed,
    });
  }

  return { compact, approvals, assetIds };
}

export type ProducedAssetCard = Extract<
  RunCard,
  { kind: "image_preview" | "video_player" | "file_delivery" }
>;

/**
 * 从已完成任务 note.entries 中提取最终产出的交付卡片,并统一经 parseSafeRunCard 校验
 * URL 协议、downloadPath 与 assetId 合法性,校验不通过直接返回 null。
 */
export function extractMediaTaskCard(task: TaskItem): ProducedAssetCard | null {
  const entries = task.note?.entries ?? [];
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i];
    if (entry?.kind !== "result" || !entry.data || typeof entry.data !== "object") continue;
    const data = entry.data as Record<string, unknown>;
    const rawAsset = data.asset as Record<string, unknown> | undefined;
    if (
      !rawAsset ||
      typeof rawAsset.assetId !== "string" ||
      typeof rawAsset.name !== "string" ||
      typeof rawAsset.url !== "string"
    ) {
      continue;
    }

    let candidate: unknown = null;
    if (rawAsset.kind === "video") {
      candidate = {
        kind: "video_player",
        assetId: rawAsset.assetId,
        name: rawAsset.name,
        url: rawAsset.url,
        ...(typeof rawAsset.durationSec === "number" ? { durationSec: rawAsset.durationSec } : {}),
      };
    } else if (rawAsset.kind === "image") {
      candidate = {
        kind: "image_preview",
        assetId: rawAsset.assetId,
        name: rawAsset.name,
        url: rawAsset.url,
        tags: [],
        ...(typeof rawAsset.width === "number" ? { width: rawAsset.width } : {}),
        ...(typeof rawAsset.height === "number" ? { height: rawAsset.height } : {}),
      };
    } else if (rawAsset.kind === "file") {
      // 文件交付卡统一走同源受控下载代理路径(经 parseSafeRunCard 校验 SAFE_DOWNLOAD_PATH)
      const safeUrlProbe = parseSafeRunCard({
        kind: "video_player",
        assetId: rawAsset.assetId,
        name: rawAsset.name,
        url: rawAsset.url,
      });
      if (!safeUrlProbe) return null;
      candidate = {
        kind: "file_delivery",
        assetId: rawAsset.assetId,
        filename: rawAsset.name,
        downloadPath: assetsApi.filePath(rawAsset.assetId),
        mimeType:
          typeof rawAsset.mimeType === "string" ? rawAsset.mimeType : "application/octet-stream",
        ...(typeof rawAsset.bytes === "number" ? { bytes: rawAsset.bytes } : {}),
      };
    } else {
      continue;
    }

    const parsed = parseSafeRunCard(candidate);
    if (
      parsed &&
      (parsed.kind === "image_preview" ||
        parsed.kind === "video_player" ||
        parsed.kind === "file_delivery")
    ) {
      return parsed;
    }
    return null;
  }
  return null;
}

/**
 * 决定后台媒体任务(media_task)在对话底部的呈现形态:
 * - 未拉取到状态、拉取失败、任务失败或已取消 → 直接隐藏(不留过程垃圾卡);
 * - 仍在后台运行(pending/running/waiting) → 轻量进行中进度条;
 * - 已完成 → 仅当产出尚未在同条消息里展示的新素材时展示成品卡,重复或无产物一律隐藏。
 */
export function resolveMediaTaskDisplay(
  status: TaskItem["status"] | null,
  hasPollError: boolean,
  producedAssetId: string | null,
  existingAssetIds: ReadonlySet<string>,
): MediaTaskDisplayMode {
  if (hasPollError || !status) return "hidden";
  if (status === "pending" || status === "running" || status === "waiting") {
    return "running";
  }
  if (status === "completed") {
    if (producedAssetId && !existingAssetIds.has(producedAssetId)) {
      return "asset";
    }
    return "hidden";
  }
  return "hidden";
}

/** 统计思考折叠块内的真实思考段数、工具步骤数与当前运行中工具(排除卡片占位)。 */
export function summarizeThoughtSteps(
  parts: readonly MessagePartLike[],
  indices: readonly number[],
): ThoughtStepSummary {
  let toolCount = 0;
  let reasoningCount = 0;
  let activeToolName: string | null = null;

  for (const idx of indices) {
    const p = parts[idx];
    if (!p) continue;
    if (p.type === "reasoning") {
      reasoningCount += 1;
    } else if (p.type === "tool-call" && p.toolName !== CARD_TOOL_NAME) {
      toolCount += 1;
      if (p.result === undefined && typeof p.toolName === "string") {
        activeToolName = p.toolName;
      }
    }
  }

  return { toolCount, reasoningCount, activeToolName };
}

/** 提取当前思考折叠块内正在运行的最后一条真实工具调用(排除卡片占位),供展示副标题与单步进度。 */
export function findActiveToolPart(
  parts: readonly MessagePartLike[],
  indices: readonly number[],
): { toolCallId?: string; toolName: string; args?: unknown } | null {
  let active: { toolCallId?: string; toolName: string; args?: unknown } | null = null;
  for (const idx of indices) {
    const p = parts[idx];
    if (
      p?.type === "tool-call" &&
      p.toolName !== CARD_TOOL_NAME &&
      p.result === undefined &&
      typeof p.toolName === "string"
    ) {
      active = { toolCallId: p.toolCallId, toolName: p.toolName, args: p.args };
    }
  }
  return active;
}

export type FilePreviewKind = "audio" | "html" | "pdf" | "text" | "none";

/** 判断交付文件的预览形态:HTML/XHTML 走隔离沙箱 iframe 渲染,PDF 走内嵌预览,纯文本走代码块。 */
export function resolveFilePreviewKind(mimeType: string, filename: string): FilePreviewKind {
  const mime = mimeType.toLowerCase().split(";", 1)[0]?.trim() ?? "";
  if (mime.startsWith("audio/") || /\.(mp3|wav|m4a|ogg|aac|flac)$/i.test(filename)) {
    return "audio";
  }
  if (mime === "text/html" || mime === "application/xhtml+xml" || /\.html?$/i.test(filename)) {
    return "html";
  }
  if (mime === "application/pdf" || (/\.pdf$/i.test(filename) && !mime.includes("html"))) {
    return "pdf";
  }
  if (
    mime.startsWith("text/") ||
    mime.includes("json") ||
    mime.includes("csv") ||
    /\.(md|markdown|txt|csv|json|srt|ass|vtt|yaml|yml|xml)$/i.test(filename)
  ) {
    return "text";
  }
  return "none";
}

/** 将纯文本或 HTML 源码按字符上限截断用于 <pre> 展示,避免大文件/内联 Base64 撑卡主页面。 */
export function formatSourcePreview(text: string, truncated: boolean, maxChars: number): string {
  if (text.length > maxChars || truncated) {
    return `${text.slice(0, maxChars)}\n\n…（内容较长，仅展示开头部分，完整内容请下载查看）`;
  }
  return text;
}
