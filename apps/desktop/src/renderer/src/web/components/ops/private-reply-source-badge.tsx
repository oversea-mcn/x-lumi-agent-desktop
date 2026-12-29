import { formatPrivateReplySource, type PrivateReplySource } from "@/lib/api";
import { cn } from "@/lib/utils";

export function PrivateReplySourceBadge({
  source,
  className,
}: {
  source?: PrivateReplySource | null;
  className?: string;
}) {
  const toneCls =
    source === "ai"
      ? "border-[var(--status-lumi-fg)]/40 bg-[var(--status-lumi-bg)]/50 text-[var(--status-lumi-fg)] dark:border-[var(--status-lumi-fg)]/45 dark:bg-[var(--status-lumi-bg)]/70"
      : source === "ai_edited"
        ? "border-[var(--status-warn-fg)]/40 bg-[var(--status-warn-bg)]/45 text-[var(--status-warn-fg)] dark:border-[var(--status-warn-fg)]/45 dark:bg-[var(--status-warn-bg)]/65"
        : "border-foreground/25 bg-card text-foreground/80 dark:border-foreground/30 dark:bg-muted/50 dark:text-foreground/85";

  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center rounded-md border px-1.5 py-px text-[10px] leading-4 font-medium whitespace-nowrap",
        toneCls,
        className,
      )}
    >
      {formatPrivateReplySource(source)}
    </span>
  );
}
