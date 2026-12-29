import { Check, Copy } from "lucide-react";
import { isValidElement, memo, type ReactNode, useEffect, useRef, useState } from "react";
import Markdown, { type Components } from "react-markdown";
import remarkCjkFriendly from "remark-cjk-friendly";
import remarkGfm from "remark-gfm";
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

function extractText(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(extractText).join("");
  if (isValidElement<{ children?: ReactNode }>(node)) {
    return extractText(node.props.children);
  }
  return "";
}

function CodeBlock({
  language,
  code,
  children,
}: {
  language: string;
  code: string;
  children: ReactNode;
}) {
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
    <div className="my-3 overflow-hidden rounded-xl border border-border/70">
      <div className="flex items-center justify-between border-b border-border/70 bg-muted/60 px-3.5 py-1.5 text-xs">
        <span className="font-mono text-[11px] font-medium lowercase text-muted-foreground">
          {language || "text"}
        </span>
        <button
          type="button"
          onClick={onCopy}
          aria-label={copied ? "已复制" : "复制代码"}
          title={copied ? "已复制" : "复制"}
          className="grid size-6 cursor-pointer place-items-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        >
          {copied ? <Check className="size-3.5 text-tide" /> : <Copy className="size-3.5" />}
        </button>
      </div>
      <pre className="overflow-x-auto bg-muted/35 p-3.5 font-mono text-[13px] leading-relaxed text-foreground">
        {children}
      </pre>
    </div>
  );
}

const MARKDOWN_COMPONENTS: Components = {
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
  h5: ({ className, ...props }) => (
    <h5
      className={cn(
        "mt-2.5 mb-1 text-sm font-medium text-foreground first:mt-0 last:mb-0",
        className,
      )}
      {...props}
    />
  ),
  h6: ({ className, ...props }) => (
    <h6
      className={cn(
        "mt-2.5 mb-1 text-xs font-medium text-muted-foreground first:mt-0 last:mb-0",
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
  a: ({ className, href, onClick, ...props }) => {
    const safeHref = isSafeLinkHref(href);
    return (
      <a
        href={safeHref}
        target={safeHref?.startsWith("/") ? undefined : "_blank"}
        rel={safeHref?.startsWith("/") ? undefined : "noopener noreferrer"}
        onClick={(e) => {
          onClick?.(e);
          if (safeHref && /^https?:\/\//i.test(safeHref) && window.lumiDesktop) {
            e.preventDefault();
            void window.lumiDesktop.openExternal(safeHref);
          }
        }}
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
        "my-2 ms-5 list-disc space-y-1 text-sm marker:text-muted-foreground/75 first:mt-0 last:mb-0 [&_ul]:my-1 [&_ul]:list-[circle] [&_ul_ul]:list-[square]",
        className,
      )}
      {...props}
    />
  ),
  ol: ({ className, ...props }) => (
    <ol
      className={cn(
        "my-2 ms-5 list-decimal space-y-1 text-sm marker:text-muted-foreground/75 first:mt-0 last:mb-0 [&_ol]:my-1",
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
    <div className="my-3 overflow-x-auto rounded-xl border border-border">
      <table className={cn("w-full border-collapse text-left text-xs", className)} {...props} />
    </div>
  ),
  thead: ({ className, ...props }) => (
    <thead className={cn("bg-muted/70 text-foreground", className)} {...props} />
  ),
  th: ({ className, ...props }) => (
    <th
      className={cn(
        "border-b border-border px-3 py-2 text-start font-medium [[align=center]]:text-center [[align=right]]:text-right",
        className,
      )}
      {...props}
    />
  ),
  td: ({ className, ...props }) => (
    <td
      className={cn(
        "border-b border-border/60 px-3 py-2 text-start align-top [[align=center]]:text-center [[align=right]]:text-right",
        className,
      )}
      {...props}
    />
  ),
  tr: ({ className, ...props }) => (
    <tr className={cn("last:[&>td]:border-b-0", className)} {...props} />
  ),
  strong: ({ className, ...props }) => (
    <strong className={cn("font-semibold text-foreground", className)} {...props} />
  ),
  pre: ({ children }) => {
    if (isValidElement<{ className?: string; children?: ReactNode }>(children)) {
      const langMatch = /language-([^\s]+)/.exec(children.props.className ?? "");
      const language = langMatch?.[1] ?? "text";
      const code = extractText(children.props.children).replace(/\n$/, "");
      return (
        <CodeBlock language={language} code={code}>
          {children}
        </CodeBlock>
      );
    }
    return (
      <pre className="my-3 overflow-x-auto rounded-xl border border-border/70 bg-muted/35 p-3.5 font-mono text-[13px] leading-relaxed text-foreground">
        {children}
      </pre>
    );
  },
  code: ({ className, children, ...props }) => {
    // 块级 code 由上层 pre 渲染，不加行内胶囊背景
    const isFenced = Boolean(className && /language-/.test(className));
    if (isFenced) {
      return (
        <code className={cn("font-mono text-[13px]", className)} {...props}>
          {children}
        </code>
      );
    }
    return (
      <code
        className={cn(
          "rounded-md bg-muted px-1.5 py-0.5 font-mono text-[0.85em] text-foreground [pre_&]:rounded-none [pre_&]:bg-transparent [pre_&]:p-0 [pre_&]:text-[13px]",
          className,
        )}
        {...props}
      >
        {children}
      </code>
    );
  },
};

const REMARK_PLUGINS = [remarkGfm, remarkCjkFriendly];

/**
 * 1:1 对齐 x-lumi-agent (assistant-ui/react-markdown) + Orca (react-markdown + remark-gfm + remark-cjk-friendly)
 */
export const RichText = memo(function RichText({ text }: { text: string }) {
  return (
    <div className="break-words text-sm text-foreground">
      <Markdown remarkPlugins={REMARK_PLUGINS} components={MARKDOWN_COMPONENTS}>
        {text}
      </Markdown>
    </div>
  );
});
