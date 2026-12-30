import {
  ActionBarPrimitive,
  AssistantRuntimeProvider,
  AuiIf,
  groupPartByType,
  MessagePrimitive,
  type ThreadMessageLike,
  ThreadPrimitive,
  useAuiState,
  useExternalStoreRuntime,
} from "@assistant-ui/react";
import type { LocalMediaItem } from "@lumi-desktop/shared";
import {
  ArrowDown,
  Check,
  CheckCircle2,
  Copy,
  Download,
  FileText,
  Folder,
  Loader2,
  MessageSquareReply,
  XCircle,
} from "lucide-react";
import { createContext, memo, type ReactNode, useContext, useMemo } from "react";
import {
  PublishApprovalCard,
  type PublishApprovalCardAdapter,
} from "@/components/chat/publish-approval-card";
import { PlatformIcon } from "@/components/platform-icon";
import { Badge } from "@/components/ui/badge";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { ApprovalItem, MessageItem, PersistedToolTrace } from "../../lib/daemon.ts";
import {
  createLocalPublishApprovalAdapter,
  localApprovalToRecord,
} from "../../lib/local-approval-adapter.ts";
import { ChainOfThoughtBlock, ReasoningNote } from "./ChainOfThought.tsx";
import { LocalMediaCard } from "./LocalMediaCards.tsx";
import { MarkdownText } from "./MarkdownText.tsx";
import { ToolStepFallback } from "./ToolActivity.tsx";

export interface LiveToolTrace {
  id: string;
  name: string;
  status: "running" | "ok" | "error";
  summary?: string;
}

interface ThreadBridgeContextValue {
  matchMentionedMedia: (text: string) => LocalMediaItem[];
  localFileUrl: (item: LocalMediaItem) => string;
  localFileUrlByPath: (rawPath: string) => string;
  onPreviewMedia: (item: LocalMediaItem) => void;
  sessionApprovals: ApprovalItem[];
  matchedRunIds: Set<string>;
  publishAdapter: PublishApprovalCardAdapter;
  onApprovalAction: (approval: ApprovalItem, action: "sign" | "reject" | "retry") => void;
}

const ThreadBridgeContext = createContext<ThreadBridgeContextValue | null>(null);

const threadGroupBy = groupPartByType({
  reasoning: ["group-thought"],
  "tool-call": ["group-thought"],
});

function extractPlainText(parts: readonly { type: string; text?: string }[]): string {
  return parts
    .filter(
      (p): p is { type: "text"; text: string } => p.type === "text" && typeof p.text === "string",
    )
    .map((p) => p.text)
    .join("\n");
}

interface ParsedUserPrompt {
  mediaPaths: string[];
  filePaths: string[];
  dirPaths: string[];
  accounts: Array<{ label: string; platform: string }>;
  docs: string[];
  body: string;
}

const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|heic|bmp|svg)$/i;
const VIDEO_EXT_RE = /\.(mp4|mov|mkv|webm|m4v|avi)$/i;

function displayBasename(rawPath: string): string {
  const cleaned = rawPath.replace(/[\\/]+$/, "");
  const parts = cleaned.split(/[\\/]/);
  return parts[parts.length - 1] || rawPath;
}

/**
 * 剥离发送时拼在用户消息头部的机器引用元信息（引用素材 / 引用文件 / 引用目录 / 目标账号 / 参考文档），
 * 仅用于前端清爽展示，绝不修改发给模型的原始 prompt。
 */
function parseUserPromptMeta(raw: string): ParsedUserPrompt {
  const lines = raw.split(/\r?\n/);
  const mediaPaths: string[] = [];
  const filePaths: string[] = [];
  const dirPaths: string[] = [];
  const accounts: Array<{ label: string; platform: string }> = [];
  const docs: string[] = [];

  const hasAny = () =>
    mediaPaths.length > 0 ||
    filePaths.length > 0 ||
    dirPaths.length > 0 ||
    accounts.length > 0 ||
    docs.length > 0;

  let idx = 0;
  while (idx < lines.length) {
    const line = lines[idx]?.trim() ?? "";
    if (!line) {
      if (hasAny()) {
        idx += 1;
        break;
      }
      idx += 1;
      continue;
    }

    const mediaMatch = /^引用素材[：:]\s*(.+)$/.exec(line);
    if (mediaMatch?.[1]) {
      for (const item of mediaMatch[1].split("、")) {
        const cleaned = item.trim();
        if (cleaned) mediaPaths.push(cleaned);
      }
      idx += 1;
      continue;
    }

    const fileMatch = /^引用文件[：:]\s*(.+)$/.exec(line);
    if (fileMatch?.[1]) {
      for (const item of fileMatch[1].split("、")) {
        const cleaned = item.trim();
        if (cleaned) filePaths.push(cleaned);
      }
      idx += 1;
      continue;
    }

    const dirMatch = /^引用目录[：:]\s*(.+)$/.exec(line);
    if (dirMatch?.[1]) {
      for (const item of dirMatch[1].split("、")) {
        const cleaned = item.trim();
        if (cleaned) dirPaths.push(cleaned);
      }
      idx += 1;
      continue;
    }

    const acctMatch = /^目标账号[：:]\s*(.+)$/.exec(line);
    if (acctMatch?.[1]) {
      for (const item of acctMatch[1].split("、")) {
        const cleaned = item.trim().replace(/^@/, "");
        if (!cleaned) continue;
        const parsed = /^(.+?)\(([^,)]+)(?:,\s*connectionId:[^)]+)?\)$/.exec(cleaned);
        if (parsed?.[1] && parsed[2]) {
          accounts.push({
            label: parsed[1].trim(),
            platform: parsed[2].trim().toLowerCase(),
          });
        } else {
          accounts.push({ label: cleaned, platform: "" });
        }
      }
      idx += 1;
      continue;
    }

    const docMatch = /^参考文档[：:]\s*(.+)$/.exec(line);
    if (docMatch?.[1]) {
      for (const item of docMatch[1].split("、")) {
        const cleaned = item.trim().replace(/^\.lumi\/knowledge\//, "");
        if (cleaned) docs.push(cleaned);
      }
      idx += 1;
      continue;
    }

    break;
  }

  const remaining = lines
    .slice(idx)
    .join("\n")
    .trim()
    .replace(/@([^\s(]+)\(([^,)]+),\s*connectionId:[^)]+\)/g, "@$1");

  return { mediaPaths, filePaths, dirPaths, accounts, docs, body: remaining };
}

const UserMessage = memo(function UserMessage() {
  const bridge = useContext(ThreadBridgeContext);
  const parts = useAuiState((s) => s.message.parts);
  const rawText = useMemo(
    () => extractPlainText(parts as readonly { type: string; text?: string }[]),
    [parts],
  );
  const parsed = useMemo(() => parseUserPromptMeta(rawText), [rawText]);
  const matchedWorkspaceMedia = useMemo(
    () => (bridge ? bridge.matchMentionedMedia(rawText) : []),
    [bridge, rawText],
  );

  // 合并工作区已扫描素材 + 粘贴/拖入的图片与视频（例如 .lumi/attachments/ 截图或外部目录视频）
  const visualMediaCards = useMemo(() => {
    const result: Array<{ item: LocalMediaItem; url: string }> = [];
    const seen = new Set<string>();

    for (const m of matchedWorkspaceMedia) {
      seen.add(m.name.toLowerCase());
      seen.add(m.relativePath.toLowerCase());
      seen.add(m.path.toLowerCase());
      result.push({ item: m, url: bridge ? bridge.localFileUrl(m) : "" });
    }

    for (const rawPath of [...parsed.mediaPaths, ...parsed.filePaths]) {
      const low = rawPath.toLowerCase();
      const baseLow = displayBasename(rawPath).toLowerCase();
      if (seen.has(low) || seen.has(baseLow)) continue;
      const isImage = IMAGE_EXT_RE.test(rawPath);
      const isVideo = VIDEO_EXT_RE.test(rawPath);
      if (!isImage && !isVideo) continue;
      seen.add(low);
      seen.add(baseLow);
      const synthetic: LocalMediaItem = {
        path: rawPath,
        relativePath: rawPath,
        name: displayBasename(rawPath),
        kind: isImage ? "image" : "video",
        sizeBytes: 0,
        modifiedAt: 0,
      };
      result.push({ item: synthetic, url: bridge ? bridge.localFileUrlByPath(rawPath) : "" });
    }
    return result;
  }, [bridge, matchedWorkspaceMedia, parsed.mediaPaths, parsed.filePaths]);

  const nonVisualFiles = useMemo(() => {
    const visualSet = new Set(
      visualMediaCards.flatMap((v) => [
        v.item.path.toLowerCase(),
        v.item.relativePath.toLowerCase(),
        v.item.name.toLowerCase(),
      ]),
    );
    return [...parsed.mediaPaths, ...parsed.filePaths].filter((p) => {
      const low = p.toLowerCase();
      return !visualSet.has(low) && !visualSet.has(displayBasename(p).toLowerCase());
    });
  }, [parsed.mediaPaths, parsed.filePaths, visualMediaCards]);

  const hasChips =
    parsed.accounts.length > 0 ||
    parsed.docs.length > 0 ||
    parsed.dirPaths.length > 0 ||
    nonVisualFiles.length > 0;

  return (
    <MessagePrimitive.Root data-role="user" className="flex w-full flex-col items-end gap-1.5">
      {visualMediaCards.length > 0 && bridge && (
        <div className="flex max-w-[78%] flex-wrap justify-end gap-1.5">
          {visualMediaCards.map(({ item, url }) => (
            <LocalMediaCard
              key={item.path}
              item={item}
              url={url}
              onPreview={bridge.onPreviewMedia}
              compact
            />
          ))}
        </div>
      )}

      {(hasChips || parsed.body) && (
        <div className="max-w-[560px] rounded-2xl bg-muted/85 px-3.5 py-2.5 text-[14px] leading-[1.65] text-foreground">
          {hasChips && (
            <div className={`flex flex-wrap items-center gap-1.5 ${parsed.body ? "mb-1.5" : ""}`}>
              {parsed.accounts.map((acct) => (
                <span
                  key={`${acct.platform}:${acct.label}`}
                  className="inline-flex items-center gap-1 rounded-md border border-border/70 bg-card/90 px-2 py-0.5 text-xs font-medium text-foreground"
                >
                  {acct.platform && (
                    <PlatformIcon platform={acct.platform} className="size-3.5 shrink-0" />
                  )}
                  <span className="max-w-[160px] truncate">{acct.label}</span>
                </span>
              ))}
              {parsed.dirPaths.map((dirPath) => (
                <span
                  key={dirPath}
                  title={dirPath}
                  className="inline-flex items-center gap-1 rounded-md border border-border/70 bg-card/90 px-2 py-0.5 text-xs text-foreground"
                >
                  <Folder className="size-3 shrink-0 text-harbor" />
                  <span className="max-w-[180px] truncate">{displayBasename(dirPath)}</span>
                </span>
              ))}
              {nonVisualFiles.map((filePath) => (
                <span
                  key={filePath}
                  title={filePath}
                  className="inline-flex items-center gap-1 rounded-md border border-border/70 bg-card/90 px-2 py-0.5 text-xs text-foreground"
                >
                  <FileText className="size-3 shrink-0 text-harbor" />
                  <span className="max-w-[180px] truncate">{displayBasename(filePath)}</span>
                </span>
              ))}
              {parsed.docs.map((doc) => (
                <span
                  key={doc}
                  className="inline-flex items-center gap-1 rounded-md border border-border/70 bg-card/90 px-2 py-0.5 text-xs text-muted-foreground"
                >
                  <FileText className="size-3 shrink-0 text-harbor" />
                  <span className="max-w-[180px] truncate">{doc}</span>
                </span>
              ))}
            </div>
          )}
          {parsed.body && (
            <p className="whitespace-pre-wrap break-words text-sm leading-relaxed">{parsed.body}</p>
          )}
        </div>
      )}
    </MessagePrimitive.Root>
  );
});

function AssistantActionBar() {
  return (
    <ActionBarPrimitive.Root
      hideWhenRunning
      autohide="not-last"
      className="mt-1.5 flex items-center gap-1 text-muted-foreground"
    >
      <Tooltip>
        <TooltipTrigger asChild>
          <ActionBarPrimitive.Copy
            className="grid size-7 cursor-pointer place-items-center rounded-lg transition-colors hover:bg-accent hover:text-foreground"
            aria-label="复制回复"
          >
            <AuiIf condition={(s) => s.message.isCopied}>
              <Check className="size-3.5 text-tide" />
            </AuiIf>
            <AuiIf condition={(s) => !s.message.isCopied}>
              <Copy className="size-3.5" />
            </AuiIf>
          </ActionBarPrimitive.Copy>
        </TooltipTrigger>
        <TooltipContent side="bottom">复制</TooltipContent>
      </Tooltip>

      <Tooltip>
        <TooltipTrigger asChild>
          <ActionBarPrimitive.ExportMarkdown
            className="grid size-7 cursor-pointer place-items-center rounded-lg transition-colors hover:bg-accent hover:text-foreground"
            aria-label="导出为 Markdown"
          >
            <Download className="size-3.5" />
          </ActionBarPrimitive.ExportMarkdown>
        </TooltipTrigger>
        <TooltipContent side="bottom">导出为 Markdown</TooltipContent>
      </Tooltip>
    </ActionBarPrimitive.Root>
  );
}

function CommentReplyApprovalCard({
  apr,
  onAction,
}: {
  apr: ApprovalItem;
  onAction: (approval: ApprovalItem, action: "sign" | "reject" | "retry") => void;
}) {
  const fp = apr.frozenPayload ?? {};
  const platform = fp.platform || "social";
  const author = fp.authorName || fp.commentAuthor || "粉丝";
  const original = fp.originalComment || fp.commentExcerpt || "";
  const replyText = fp.replyText || "";

  const statusLabel =
    apr.status === "pending"
      ? { text: "待审核", variant: "warn" as const }
      : apr.status === "executing" || apr.status === "approved"
        ? { text: "发送中", variant: "lumi" as const }
        : apr.status === "succeeded"
          ? { text: "已回复", variant: "ok" as const }
          : apr.status === "failed"
            ? { text: "发送失败", variant: "err" as const }
            : { text: "已打回", variant: "muted" as const };

  return (
    <div className="soft-card my-2 w-full max-w-xl rounded-xl border border-border p-3.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-semibold text-foreground">
          <PlatformIcon platform={platform} className="size-4 shrink-0" />
          <MessageSquareReply className="size-3.5 text-muted-foreground" />
          <span className="truncate">回复 {author}</span>
        </div>
        <Badge variant={statusLabel.variant}>{statusLabel.text}</Badge>
      </div>
      {original && (
        <p className="mt-2 rounded-lg bg-muted/60 px-2.5 py-1.5 text-xs text-muted-foreground">
          原评论：{original}
        </p>
      )}
      {replyText && (
        <p className="mt-2 whitespace-pre-wrap text-xs leading-relaxed text-foreground">
          {replyText}
        </p>
      )}
      {apr.errorMessage && (
        <p className="mt-2 text-xs text-[var(--status-err-fg)]">{apr.errorMessage}</p>
      )}
      {(apr.status === "pending" || apr.status === "failed") && (
        <div className="mt-3 flex flex-wrap gap-2">
          {apr.status === "pending" && (
            <>
              <button
                type="button"
                onClick={() => onAction(apr, "sign")}
                className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg bg-beacon px-3 text-xs font-medium text-white hover:bg-beacon/90"
              >
                <CheckCircle2 className="size-3.5" />
                通过并回复
              </button>
              <button
                type="button"
                onClick={() => onAction(apr, "reject")}
                className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-border bg-card px-3 text-xs text-muted-foreground hover:text-foreground"
              >
                <XCircle className="size-3.5" />
                打回
              </button>
            </>
          )}
          {apr.status === "failed" && (
            <button
              type="button"
              onClick={() => onAction(apr, "retry")}
              className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg bg-beacon px-3 text-xs font-medium text-white hover:bg-beacon/90"
            >
              重新发送
            </button>
          )}
        </div>
      )}
    </div>
  );
}

const AssistantMessage = memo(function AssistantMessage() {
  const bridge = useContext(ThreadBridgeContext);
  const messageRunning = useAuiState((s) => s.message.status?.type === "running");
  const isLast = useAuiState((s) => s.message.isLast);
  const parts = useAuiState((s) => s.message.parts);
  const customMeta = useAuiState(
    (s) => s.message.metadata?.custom as { runStartedAtMs?: unknown; runId?: unknown } | undefined,
  );
  const runStartedAtMs =
    typeof customMeta?.runStartedAtMs === "number" &&
    Number.isFinite(customMeta.runStartedAtMs) &&
    customMeta.runStartedAtMs > 0
      ? customMeta.runStartedAtMs
      : undefined;
  const messageRunId = typeof customMeta?.runId === "string" ? customMeta.runId : null;

  const messageApprovals = useMemo(() => {
    if (!bridge || bridge.sessionApprovals.length === 0) return [];
    return bridge.sessionApprovals.filter((apr) => {
      if (messageRunId && apr.runId === messageRunId) return true;
      if (isLast && (!apr.runId || !bridge.matchedRunIds.has(apr.runId))) return true;
      return false;
    });
  }, [bridge, isLast, messageRunId]);

  const rawText = useMemo(
    () => extractPlainText(parts as readonly { type: string; text?: string }[]),
    [parts],
  );
  const mentionedMedia = useMemo(
    () => (!messageRunning && bridge ? bridge.matchMentionedMedia(rawText) : []),
    [bridge, messageRunning, rawText],
  );

  const hasContent = parts.some(
    (p) =>
      (p.type === "text" && p.text.trim().length > 0) ||
      p.type === "reasoning" ||
      p.type === "tool-call",
  );

  return (
    <MessagePrimitive.Root data-role="assistant" className="group/assistant relative w-full">
      <div className="min-w-0 text-foreground">
        {messageRunning && !hasContent && (
          <div className="flex items-center gap-2 py-1 text-xs font-medium text-muted-foreground">
            <Loader2 className="size-3.5 animate-spin text-tide" />
            <span className="aui-shimmer">正在思考…</span>
          </div>
        )}

        <MessagePrimitive.GroupedParts groupBy={threadGroupBy}>
          {({ part, children }) => {
            switch (part.type) {
              case "group-thought": {
                const running = part.status.type === "running" || messageRunning;
                return (
                  <ChainOfThoughtBlock
                    indices={part.indices}
                    running={running}
                    startedAtMs={runStartedAtMs}
                  >
                    {children}
                  </ChainOfThoughtBlock>
                );
              }
              case "text":
                return (
                  <div className="max-w-[92%] text-[14px] leading-[1.75]">
                    <MarkdownText />
                  </div>
                );
              case "reasoning":
                return <ReasoningNote text={part.text} />;
              case "tool-call":
                return <ToolStepFallback {...part} />;
              default:
                return null;
            }
          }}
        </MessagePrimitive.GroupedParts>

        {mentionedMedia.length > 0 && bridge && (
          <div className="mt-3 flex flex-wrap items-stretch gap-2.5">
            {mentionedMedia.map((item) => (
              <LocalMediaCard
                key={item.path}
                item={item}
                url={bridge.localFileUrl(item)}
                onPreview={bridge.onPreviewMedia}
              />
            ))}
          </div>
        )}

        {bridge && messageApprovals.length > 0 && (
          <div className="mt-3 space-y-2.5">
            {messageApprovals.map((apr) =>
              apr.kind === "social_publish" ? (
                <PublishApprovalCard
                  key={apr.id}
                  approvalId={apr.id}
                  initialRecord={localApprovalToRecord(apr)}
                  adapter={bridge.publishAdapter}
                  fallbackTitle={apr.summary}
                  generating={messageRunning}
                />
              ) : (
                <CommentReplyApprovalCard
                  key={apr.id}
                  apr={apr}
                  onAction={bridge.onApprovalAction}
                />
              ),
            )}
          </div>
        )}

        <AssistantActionBar />
      </div>
    </MessagePrimitive.Root>
  );
});

const THREAD_MESSAGE_COMPONENTS = {
  UserMessage,
  AssistantMessage,
};

const ThreadMessagesViewport = memo(function ThreadMessagesViewport({
  welcomeTitle,
  welcomeSubtitle,
  starterCards,
  onSelectStarterPrompt,
}: {
  welcomeTitle: string;
  welcomeSubtitle: string;
  starterCards: Array<{ title: string; desc: string; prompt: string }>;
  onSelectStarterPrompt: (prompt: string) => void;
}) {
  return (
    <ThreadPrimitive.Viewport className="relative flex-1 overflow-y-auto px-6 py-6">
      <div className="mx-auto flex max-w-3xl flex-col gap-6 pb-8">
        <ThreadPrimitive.Empty>
          <div className="mx-auto mt-10 max-w-xl text-center">
            <h1 className="text-[22px] font-semibold tracking-tight text-foreground">
              {welcomeTitle}
            </h1>
            <p className="mt-1.5 text-sm text-muted-foreground">{welcomeSubtitle}</p>
            <div className="mt-6 grid grid-cols-2 gap-2.5 text-left">
              {starterCards.map((card) => (
                <button
                  key={card.title}
                  type="button"
                  onClick={() => onSelectStarterPrompt(card.prompt)}
                  className="soft-card flex cursor-pointer flex-col rounded-xl border border-border p-3.5 transition-colors hover:border-foreground/20 hover:bg-muted/30"
                >
                  <span className="text-[13px] font-semibold text-foreground">{card.title}</span>
                  <span className="mt-1 text-xs text-muted-foreground">{card.desc}</span>
                </button>
              ))}
            </div>
          </div>
        </ThreadPrimitive.Empty>

        <ThreadPrimitive.Messages components={THREAD_MESSAGE_COMPONENTS} />
      </div>

      <ThreadPrimitive.ScrollToBottom asChild>
        <button
          type="button"
          aria-label="滚动到底部"
          className="sticky bottom-3 left-1/2 z-10 mx-auto flex size-8 -translate-x-1/2 cursor-pointer items-center justify-center rounded-full border border-border bg-card/95 text-muted-foreground shadow-md transition-colors hover:text-foreground disabled:pointer-events-none disabled:opacity-0"
        >
          <ArrowDown className="size-4" />
        </button>
      </ThreadPrimitive.ScrollToBottom>
    </ThreadPrimitive.Viewport>
  );
});

type ThreadPart = Exclude<ThreadMessageLike["content"], string>[number];

function buildThreadMessages(
  messages: MessageItem[],
  live: {
    activeRunId: string | null;
    runStartedAtMs?: number;
    streamingThinking: string;
    streamingText: string;
    toolTraces: LiveToolTrace[];
  },
): ThreadMessageLike[] {
  const result: ThreadMessageLike[] = messages.map((msg) => {
    if (msg.role === "user") {
      return {
        id: String(msg.id),
        role: "user",
        content: [{ type: "text", text: msg.contentText }],
        createdAt: new Date(msg.createdAt),
      };
    }

    const content: ThreadPart[] = [];
    const persistedThinking =
      typeof msg.meta?.thinking === "string" && msg.meta.thinking.trim() ? msg.meta.thinking : null;
    if (persistedThinking) {
      content.push({ type: "reasoning", text: persistedThinking });
    }
    const persistedTools = Array.isArray(msg.meta?.toolTraces)
      ? (msg.meta.toolTraces as PersistedToolTrace[])
      : [];
    for (const tool of persistedTools) {
      content.push({
        type: "tool-call",
        toolCallId: tool.id,
        toolName: tool.name,
        args: {},
        result: tool.summary ?? "ok",
        isError: tool.status === "error",
      });
    }
    if (msg.contentText) {
      content.push({ type: "text", text: msg.contentText });
    }

    return {
      id: String(msg.id),
      role: "assistant",
      content,
      status: { type: "complete", reason: "stop" },
      createdAt: new Date(msg.createdAt),
      metadata: {
        custom: {
          runId: msg.runId ?? undefined,
        },
      },
    };
  });

  if (
    live.activeRunId ||
    live.streamingText ||
    live.streamingThinking ||
    live.toolTraces.length > 0
  ) {
    const liveParts: ThreadPart[] = [];
    if (live.streamingThinking) {
      liveParts.push({ type: "reasoning", text: live.streamingThinking });
    }
    for (const t of live.toolTraces) {
      liveParts.push({
        type: "tool-call",
        toolCallId: t.id,
        toolName: t.name,
        args: {},
        ...(t.status === "running"
          ? {}
          : { result: t.summary ?? "ok", isError: t.status === "error" }),
      });
    }
    if (live.streamingText) {
      liveParts.push({ type: "text", text: live.streamingText });
    }
    result.push({
      id: "live-turn",
      role: "assistant",
      content: liveParts,
      status: live.activeRunId ? { type: "running" } : { type: "complete", reason: "stop" },
      metadata: {
        custom: {
          runStartedAtMs: live.runStartedAtMs,
          runId: live.activeRunId ?? undefined,
        },
      },
    });
  }

  return result;
}

export interface DesktopChatThreadProps {
  messages: MessageItem[];
  activeRunId: string | null;
  runStartedAtMs?: number;
  streamingThinking: string;
  streamingText: string;
  toolTraces: LiveToolTrace[];
  welcomeTitle: string;
  welcomeSubtitle: string;
  starterCards: Array<{ title: string; desc: string; prompt: string }>;
  onSelectStarterPrompt: (prompt: string) => void;
  matchMentionedMedia: (text: string) => LocalMediaItem[];
  localFileUrl: (item: LocalMediaItem) => string;
  localFileUrlByPath: (rawPath: string) => string;
  onPreviewMedia: (item: LocalMediaItem) => void;
  sessionApprovals: ApprovalItem[];
  onApprovalUpdated?: (approval: ApprovalItem) => void;
  onApprovalAction: (approval: ApprovalItem, action: "sign" | "reject" | "retry") => void;
  composerSlot: ReactNode;
}

export function DesktopChatThread({
  messages,
  activeRunId,
  runStartedAtMs,
  streamingThinking,
  streamingText,
  toolTraces,
  welcomeTitle,
  welcomeSubtitle,
  starterCards,
  onSelectStarterPrompt,
  matchMentionedMedia,
  localFileUrl,
  localFileUrlByPath,
  onPreviewMedia,
  sessionApprovals,
  onApprovalUpdated,
  onApprovalAction,
  composerSlot,
}: DesktopChatThreadProps) {
  const threadMessages = useMemo(
    () =>
      buildThreadMessages(messages, {
        activeRunId,
        runStartedAtMs,
        streamingThinking,
        streamingText,
        toolTraces,
      }),
    [messages, activeRunId, runStartedAtMs, streamingThinking, streamingText, toolTraces],
  );

  const matchedRunIds = useMemo(() => {
    const set = new Set<string>();
    for (const m of messages) {
      if (m.role === "assistant" && m.runId) set.add(m.runId);
    }
    if (activeRunId) set.add(activeRunId);
    return set;
  }, [messages, activeRunId]);

  const publishAdapter = useMemo(
    () => createLocalPublishApprovalAdapter(onApprovalUpdated),
    [onApprovalUpdated],
  );

  const runtime = useExternalStoreRuntime<ThreadMessageLike>({
    isRunning: Boolean(activeRunId),
    messages: threadMessages,
    convertMessage: (m) => m,
    onNew: async () => {
      // 发送由自定义 composerSlot 处理（支持 @ 附件、/ 技能、多引擎模型与 steer）
    },
  });

  const bridgeValue = useMemo<ThreadBridgeContextValue>(
    () => ({
      matchMentionedMedia,
      localFileUrl,
      localFileUrlByPath,
      onPreviewMedia,
      sessionApprovals,
      matchedRunIds,
      publishAdapter,
      onApprovalAction,
    }),
    [
      matchMentionedMedia,
      localFileUrl,
      localFileUrlByPath,
      onPreviewMedia,
      sessionApprovals,
      matchedRunIds,
      publishAdapter,
      onApprovalAction,
    ],
  );

  return (
    <ThreadBridgeContext.Provider value={bridgeValue}>
      <AssistantRuntimeProvider runtime={runtime}>
        <ThreadPrimitive.Root className="relative flex min-h-0 flex-1 flex-col bg-card">
          <ThreadMessagesViewport
            welcomeTitle={welcomeTitle}
            welcomeSubtitle={welcomeSubtitle}
            starterCards={starterCards}
            onSelectStarterPrompt={onSelectStarterPrompt}
          />

          <ThreadPrimitive.ViewportFooter className="shrink-0 bg-card px-6 pb-5 pt-2">
            {composerSlot}
          </ThreadPrimitive.ViewportFooter>
        </ThreadPrimitive.Root>
      </AssistantRuntimeProvider>
    </ThreadBridgeContext.Provider>
  );
}
