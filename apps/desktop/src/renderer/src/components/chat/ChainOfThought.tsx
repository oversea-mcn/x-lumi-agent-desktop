import { useAuiState, useScrollLock } from "@assistant-ui/react";
import { Brain, Check, ChevronDown, Loader2 } from "lucide-react";
import { Collapsible } from "radix-ui";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { friendlyStepName, friendlyStepSubtitle } from "./ToolActivity.tsx";

const ANIMATION_DURATION = 200;

function formatElapsed(sec: number): string {
  const s = Math.max(1, Math.round(sec));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return rem > 0 ? `${m}m ${rem}s` : `${m}m`;
}

/**
 * 1:1 对齐 x-lumi-agent/apps/web/src/components/chat/reasoning.tsx：
 * 把同一回合内的思考过程和所有工具调用合并为单一紧凑折叠行，
 * 完成后默认收起为「思考并完成了 N 个步骤 >」，彻底消除工具调用胶囊刷屏。
 */
export function ChainOfThoughtBlock({
  indices,
  running,
  startedAtMs,
  durationSec,
  children,
}: {
  indices: readonly number[];
  running: boolean;
  startedAtMs?: number;
  durationSec?: number;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const mountStartRef = useRef<number>(startedAtMs ?? Date.now());
  const lockScroll = useScrollLock(rootRef, ANIMATION_DURATION);
  const [liveSec, setLiveSec] = useState<number>(() =>
    running
      ? Math.max(0, Math.floor((Date.now() - (startedAtMs ?? mountStartRef.current)) / 1000))
      : 0,
  );

  useEffect(() => {
    if (!running) return;
    const base = startedAtMs ?? mountStartRef.current;
    const update = () => setLiveSec(Math.max(1, Math.floor((Date.now() - base) / 1000)));
    update();
    const id = window.setInterval(update, 1000);
    return () => window.clearInterval(id);
  }, [running, startedAtMs]);

  const parts = useAuiState((s) => s.message.parts);

  const { toolCount, reasoningCount, activeTool } = useMemo(() => {
    let tools = 0;
    let reasonings = 0;
    let latestActive: { toolName: string; args: unknown } | null = null;
    for (const idx of indices) {
      const part = parts[idx];
      if (!part) continue;
      if (part.type === "reasoning") {
        if (part.text.trim()) reasonings += 1;
      } else if (part.type === "tool-call") {
        tools += 1;
        if (part.result === undefined) {
          latestActive = { toolName: part.toolName, args: part.args };
        }
      }
    }
    return { toolCount: tools, reasoningCount: reasonings, activeTool: latestActive };
  }, [parts, indices]);

  const handleOpenChange = useCallback(
    (next: boolean) => {
      lockScroll();
      setOpen(next);
    },
    [lockScroll],
  );

  if (toolCount === 0 && reasoningCount === 0) {
    return null;
  }

  const durationSuffix = durationSec && durationSec > 0 ? ` · ${formatElapsed(durationSec)}` : "";
  const liveSuffix = liveSec > 0 ? ` · ${formatElapsed(liveSec)}` : "";
  const activeToolSubtitle = activeTool
    ? friendlyStepSubtitle(activeTool.toolName, activeTool.args)
    : null;

  let label: string;
  if (running) {
    if (activeTool) {
      const action = friendlyStepName(activeTool.toolName);
      label = activeToolSubtitle
        ? `正在${action}：${activeToolSubtitle}…${liveSuffix}`
        : `正在${action}…${liveSuffix}`;
    } else if (toolCount > 0) {
      label = `思考与处理中（已完成 ${toolCount} 步）…${liveSuffix}`;
    } else {
      label = `正在思考…${liveSuffix}`;
    }
  } else if (toolCount > 0 && reasoningCount > 0) {
    label = `思考并完成了 ${toolCount} 个步骤${durationSuffix}`;
  } else if (toolCount > 0) {
    label = `完成了 ${toolCount} 个步骤${durationSuffix}`;
  } else {
    label = `思考过程${durationSuffix}`;
  }

  return (
    <Collapsible.Root
      ref={rootRef}
      open={open}
      onOpenChange={handleOpenChange}
      className="mb-2.5 w-full"
    >
      <Collapsible.Trigger
        type="button"
        className="group/cot flex w-fit max-w-full cursor-pointer items-center gap-1.5 rounded-lg py-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
      >
        {running ? (
          <Loader2 className="size-3.5 shrink-0 animate-spin text-tide" />
        ) : toolCount > 0 ? (
          <Check className="size-3.5 shrink-0 text-tide" />
        ) : (
          <Brain className="size-3.5 shrink-0 text-tide" />
        )}
        <span className={cn("truncate tabular-nums", running && "aui-shimmer")}>{label}</span>
        <ChevronDown className="size-3.5 shrink-0 -rotate-90 transition-transform duration-200 group-data-open/cot:rotate-0" />
      </Collapsible.Trigger>

      <Collapsible.Content className="overflow-hidden data-closed:animate-[collapsible-up_200ms_ease-out] data-open:animate-[collapsible-down_200ms_ease-out]">
        <div className="mt-1.5 max-h-80 space-y-2 overflow-y-auto border-s-2 border-border/80 py-1 ps-3.5 text-xs text-muted-foreground">
          {children}
        </div>
      </Collapsible.Content>
    </Collapsible.Root>
  );
}

export function ReasoningNote({ text }: { text: string }) {
  if (!text.trim()) return null;
  return (
    <p className="whitespace-pre-wrap text-xs leading-relaxed text-muted-foreground">{text}</p>
  );
}
