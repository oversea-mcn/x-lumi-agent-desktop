import type { TextMessagePartProps } from "@assistant-ui/react";
import {
  type CodeHeaderProps,
  MarkdownTextPrimitive,
  memoizeMarkdownComponents,
  useIsMarkdownCodeBlock,
} from "@assistant-ui/react-markdown";
import { Check, Copy } from "lucide-react";
import { type FC, memo, useEffect, useRef, useState } from "react";
import remarkCjkFriendly from "remark-cjk-friendly";
import remarkGfm from "remark-gfm";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

function isSafeLinkHref(href: string | undefined): string | undefined {
  if (!href) return undefined;
  const trimmed = href.trim();
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return trimmed;
  try {
    const u = new URL(trimmed);
    if (u.protocol === "https:" || u.protocol === "http:" || u.protocol === "mailto:") {
      return trimmed;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

const CodeHeader: FC<CodeHeaderProps> = ({ language, code }) => {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    },
    [],
  );

  const onCopy = () => {
    if (!code || copied) return;
    void navigator.clipboard?.writeText(code).then(() => {
      setCopied(true);
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => setCopied(false), 1800);
    });
  };

  return (
    <div className="aui-code-header-root mt-3 flex items-center justify-between rounded-t-xl border border-b-0 border-border/70 bg-muted/60 px-3.5 py-1.5 text-xs">
      <span className="font-mono text-[11px] font-medium lowercase text-muted-foreground">
        {language || "text"}
      </span>
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            onClick={onCopy}
            aria-label={copied ? "已复制" : "复制代码"}
            className="grid size-6 cursor-pointer place-items-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            {copied ? <Check className="size-3.5 text-tide" /> : <Copy className="size-3.5" />}
          </button>
        </TooltipTrigger>
        <TooltipContent side="top">{copied ? "已复制" : "复制"}</TooltipContent>
      </Tooltip>
    </div>
  );
};

const defaultComponents = memoizeMarkdownComponents({
  h1: ({ className, ...props }) => (
    <h1
      className={cn(
        "mt-5 mb-2 scroll-m-20 text-lg font-semibold tracking-tight text-foreground first:mt-0 last:mb-0",
        className,
      )}
      {...props}
    />
  ),
  h2: ({ className, ...props }) => (
    <h2
      className={cn(
        "mt-4 mb-1.5 scroll-m-20 text-base font-semibold tracking-tight text-foreground first:mt-0 last:mb-0",
        className,
      )}
      {...props}
    />
  ),
  h3: ({ className, ...props }) => (
    <h3
      className={cn(
        "mt-3.5 mb-1 scroll-m-20 text-sm font-semibold text-foreground first:mt-0 last:mb-0",
        className,
      )}
      {...props}
    />
  ),
  h4: ({ className, ...props }) => (
    <h4
      className={cn(
        "mt-3 mb-1 scroll-m-20 text-sm font-medium text-foreground first:mt-0 last:mb-0",
        className,
      )}
      {...props}
    />
  ),
  p: ({ className, ...props }) => (
    <p
      className={cn("my-2.5 text-sm leading-relaxed first:mt-0 last:mb-0", className)}
      {...props}
    />
  ),
  a: ({ className, href, ...props }) => {
    const safeHref = isSafeLinkHref(href);
    return (
      <a
        href={safeHref}
        target={safeHref?.startsWith("/") ? undefined : "_blank"}
        rel={safeHref?.startsWith("/") ? undefined : "noopener noreferrer"}
        className={cn(
          "text-primary underline decoration-primary/40 underline-offset-2 transition-colors hover:text-primary/80 hover:decoration-primary",
          className,
        )}
        {...props}
      />
    );
  },
  blockquote: ({ className, ...props }) => (
    <blockquote
      className={cn(
        "my-2.5 border-s-2 border-border ps-3.5 text-sm text-muted-foreground",
        className,
      )}
      {...props}
    />
  ),
  ul: ({ className, ...props }) => (
    <ul
      className={cn(
        "my-2 ms-5 list-disc space-y-1 text-sm marker:text-muted-foreground/75 first:mt-0 last:mb-0",
        className,
      )}
      {...props}
    />
  ),
  ol: ({ className, ...props }) => (
    <ol
      className={cn(
        "my-2 ms-5 list-decimal space-y-1 text-sm marker:text-muted-foreground/75 first:mt-0 last:mb-0",
        className,
      )}
      {...props}
    />
  ),
  li: ({ className, ...props }) => (
    <li className={cn("leading-relaxed [&>p]:my-1", className)} {...props} />
  ),
  hr: ({ className, ...props }) => (
    <hr className={cn("my-4 border-border/80", className)} {...props} />
  ),
  table: ({ className, ...props }) => (
    <div className="my-3.5 overflow-x-auto rounded-xl border border-border/80 bg-card shadow-2xs">
      <table
        className={cn(
          "w-full min-w-max border-collapse text-left text-[13px] leading-relaxed",
          className,
        )}
        {...props}
      />
    </div>
  ),
  thead: ({ className, ...props }) => (
    <thead className={cn("bg-muted/60 text-foreground", className)} {...props} />
  ),
  th: ({ className, ...props }) => (
    <th
      className={cn(
        "whitespace-nowrap border-b border-border/80 px-3.5 py-2.5 text-start text-xs font-semibold text-foreground/90 [[align=center]]:text-center [[align=right]]:text-right",
        className,
      )}
      {...props}
    />
  ),
  td: ({ className, ...props }) => (
    <td
      className={cn(
        "min-w-[88px] max-w-[360px] border-b border-border/50 px-3.5 py-2.5 text-start align-top break-words text-foreground/85 [[align=center]]:text-center [[align=right]]:text-right",
        className,
      )}
      {...props}
    />
  ),
  tr: ({ className, ...props }) => (
    <tr
      className={cn("transition-colors hover:bg-muted/30 last:[&>td]:border-b-0", className)}
      {...props}
    />
  ),
  strong: ({ className, ...props }) => (
    <strong className={cn("font-semibold text-foreground", className)} {...props} />
  ),
  pre: ({ className, ...props }) => (
    <pre
      className={cn(
        "overflow-x-auto rounded-t-none rounded-b-xl border border-t-0 border-border/70 bg-muted/35 p-3.5 font-mono text-[13px] leading-relaxed",
        className,
      )}
      {...props}
    />
  ),
  code: function Code({ className, ...props }) {
    const isCodeBlock = useIsMarkdownCodeBlock();
    return (
      <code
        className={cn(
          !isCodeBlock &&
            "rounded-md bg-muted px-1.5 py-0.5 font-mono text-[0.85em] text-foreground",
          className,
        )}
        {...props}
      />
    );
  },
  CodeHeader,
});

const MarkdownTextImpl: FC<Partial<TextMessagePartProps>> = () => (
  <MarkdownTextPrimitive
    remarkPlugins={[remarkGfm, remarkCjkFriendly]}
    className="aui-md break-words text-sm text-foreground"
    components={defaultComponents}
    defer
  />
);

export const MarkdownText = memo(MarkdownTextImpl);
