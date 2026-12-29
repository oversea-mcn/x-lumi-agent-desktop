import { cva, type VariantProps } from "class-variance-authority";
import type * as React from "react";
import { cn } from "@/lib/utils";

const badgeVariants = cva(
  "inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium transition-colors",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground",
        secondary: "bg-secondary text-secondary-foreground",
        outline: "border border-border text-foreground",
        muted: "bg-muted text-muted-foreground",
        warn: "bg-[var(--status-warn-bg)] text-[var(--status-warn-fg)]",
        ok: "bg-[var(--status-ok-bg)] text-[var(--status-ok-fg)]",
        err: "bg-[var(--status-err-bg)] text-[var(--status-err-fg)]",
        lumi: "bg-[var(--status-lumi-bg)] text-[var(--status-lumi-fg)]",
      },
    },
    defaultVariants: {
      variant: "secondary",
    },
  },
);

export function Badge({
  className,
  variant,
  ...props
}: React.ComponentProps<"span"> & VariantProps<typeof badgeVariants>) {
  return <span className={cn(badgeVariants({ variant }), className)} {...props} />;
}
