import {
  ActionBarPrimitive,
  AssistantRuntimeProvider,
  AuiIf,
  groupPartByType,
  MessagePrimitive,
  type TextMessagePartComponent,
  type ThreadMessageLike,
  ThreadPrimitive,
  useAuiState,
  useExternalStoreRuntime,
} from "@assistant-ui/react";
import type { LocalMediaItem } from "@lumi-desktop/shared";
import { ArrowDown, Check, CheckCircle2, Copy, Download, Loader2, XCircle } from "lucide-react";
import { createContext, type ReactNode, useContext, useMemo } from "react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { ApprovalItem, MessageItem, PersistedToolTrace } from "../../lib/daemon.ts";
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
  onPreviewMedia: (item: LocalMediaItem) => void;
  sessionApprovals: ApprovalItem[];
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

const UserText: TextMessagePartComponent = ({ text }) => (
  <p className="whitespace-pre-wrap break-words text-sm leading-relaxed">{text}</p>
);

function UserMessage() {
  const bridge = useContext(ThreadBridgeContext);
  const parts = useAuiState((s) => s.message.parts);
  const rawText = useMemo(
    () => extractPlainText(parts as readonly { type: string; text?: string }[]),
    [parts],
  );
  const matchedMedia = useMemo(
    () => (bridge ? bridge.matchMentionedMedia(rawText) : []),
    [bridge, rawText],
  );

  return (
    <MessagePrimitive.Root data-role="user" className="flex w-full flex-col items-end gap-2">
      {matchedMedia.length > 0 && bridge && (
        <div className="flex max-w-[78%] flex-wrap justify-end gap-2">
          {matchedMedia.map((item) => (
            <LocalMediaCard
              key={item.path}
              item={item}
              url={bridge.localFileUrl(item)}
              onPreview={bridge.onPreviewMedia}
            />
          ))}
        </div>
      )}
      <div className="max-w-[560px] rounded-2xl bg-muted/85 px-4 py-2.5 text-[14px] leading-[1.65] text-foreground">
        <MessagePrimitive.Parts components={{ Text: UserText }} />
      </div>
    </MessagePrimitive.Root>
  );
}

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

function AssistantMessage() {
  const bridge = useContext(ThreadBridgeContext);
  const messageRunning = useAuiState((s) => s.message.status?.type === "running");
  const isLast = useAuiState((s) => s.message.isLast);
  const parts = useAuiState((s) => s.message.parts);
  const runStartedAtMs = useAuiState((s) => {
    const ts = (s.message.metadata?.custom as { runStartedAtMs?: unknown } | undefined)
      ?.runStartedAtMs;
    return typeof ts === "number" && Number.isFinite(ts) && ts > 0 ? ts : undefined;
  });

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

        {isLast && bridge && bridge.sessionApprovals.length > 0 && (
          <div className="mt-3 space-y-2.5">
            {bridge.sessionApprovals.map((apr) => (
              <div
                key={apr.id}
                className="soft-card rounded-2xl border border-beacon/40 bg-beacon/[0.06] p-4"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold uppercase tracking-wide text-beacon">
                    {apr.kind === "social_publish" ? "发布签核" : "回复签核"}
                  </span>
                  <span className="rounded-full border border-border bg-card px-2 py-0.5 text-[11px] text-muted-foreground">
                    {apr.status}
                  </span>
                </div>
                <div className="mt-1.5 text-sm font-medium text-foreground">{apr.summary}</div>
                <pre className="mt-2 max-h-40 overflow-auto rounded-lg border border-border bg-card p-2.5 text-[11px] text-muted-foreground">
                  {JSON.stringify(apr.frozenPayload, null, 2)}
                </pre>
                {apr.errorMessage && (
                  <p className="mt-2 text-xs text-destructive">{apr.errorMessage}</p>
                )}
                <div className="mt-3 flex flex-wrap gap-2">
                  {apr.status === "pending" && (
                    <>
                      <button
                        type="button"
                        onClick={() => bridge.onApprovalAction(apr, "sign")}
                        className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-beacon px-3 py-1.5 text-xs font-medium text-white hover:opacity-90"
                      >
                        <CheckCircle2 className="size-3.5" />
                        签字并执行
                      </button>
                      <button
                        type="button"
                        onClick={() => bridge.onApprovalAction(apr, "reject")}
                        className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-1.5 text-xs text-muted-foreground hover:text-foreground"
                      >
                        <XCircle className="size-3.5" />
                        驳回
                      </button>
                    </>
                  )}
                  {apr.status === "failed" && (
                    <button
                      type="button"
                      onClick={() => bridge.onApprovalAction(apr, "retry")}
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-beacon px-3 py-1.5 text-xs font-medium text-white hover:opacity-90"
                    >
                      重新执行
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}

        <AssistantActionBar />
      </div>
    </MessagePrimitive.Root>
  );
}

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
      id: live.activeRunId ? `live-${live.activeRunId}` : "live-turn",
      role: "assistant",
      content: liveParts,
      status: live.activeRunId ? { type: "running" } : { type: "complete", reason: "stop" },
      metadata: {
        custom: {
          runStartedAtMs: live.runStartedAtMs,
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
  onPreviewMedia: (item: LocalMediaItem) => void;
  sessionApprovals: ApprovalItem[];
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
  onPreviewMedia,
  sessionApprovals,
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
      onPreviewMedia,
      sessionApprovals,
      onApprovalAction,
    }),
    [matchMentionedMedia, localFileUrl, onPreviewMedia, sessionApprovals, onApprovalAction],
  );

  return (
    <ThreadBridgeContext.Provider value={bridgeValue}>
      <AssistantRuntimeProvider runtime={runtime}>
        <ThreadPrimitive.Root className="relative flex min-h-0 flex-1 flex-col bg-card">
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
                        <span className="text-[13px] font-semibold text-foreground">
                          {card.title}
                        </span>
                        <span className="mt-1 text-xs text-muted-foreground">{card.desc}</span>
                      </button>
                    ))}
                  </div>
                </div>
              </ThreadPrimitive.Empty>

              <ThreadPrimitive.Messages
                components={{
                  UserMessage,
                  AssistantMessage,
                }}
              />
            </div>

            <ThreadPrimitive.ScrollToBottom asChild>
              <button
                type="button"
                aria-label="滚动到底部"
                className="sticky bottom-3 left-1/2 z-10 mx-auto flex size-8 -translate-x-1/2 cursor-pointer items-center justify-center rounded-full border border-border bg-card/95 text-muted-foreground shadow-md backdrop-blur transition-colors hover:text-foreground disabled:pointer-events-none disabled:opacity-0"
              >
                <ArrowDown className="size-4" />
              </button>
            </ThreadPrimitive.ScrollToBottom>
          </ThreadPrimitive.Viewport>

          <ThreadPrimitive.ViewportFooter className="shrink-0 bg-card px-6 pb-5 pt-2">
            {composerSlot}
          </ThreadPrimitive.ViewportFooter>
        </ThreadPrimitive.Root>
      </AssistantRuntimeProvider>
    </ThreadBridgeContext.Provider>
  );
}
