import {
  CircleAlert,
  CircleCheck,
  CircleDashed,
  TriangleAlert,
  type LucideIcon,
} from "lucide-react";

import { cn } from "@/lib/utils";

import type { ChainState } from "./trust-chain";

const APPEARANCE: Record<
  ChainState,
  { icon: LucideIcon; className: string; iconClassName: string }
> = {
  ok: {
    icon: CircleCheck,
    className: "border-emerald-600/25 bg-emerald-500/10",
    iconClassName: "text-emerald-600 dark:text-emerald-400",
  },
  action: {
    icon: CircleAlert,
    className: "border-amber-500/30 bg-amber-500/10",
    iconClassName: "text-amber-600 dark:text-amber-400",
  },
  error: {
    icon: TriangleAlert,
    className: "border-destructive/40 bg-destructive/10",
    iconClassName: "text-destructive",
  },
  waiting: {
    icon: CircleDashed,
    className: "border-dashed",
    iconClassName: "text-muted-foreground",
  },
};

/** A key's standing as a chip, like the installations' StateBadge: icon and wording both carry it, not colour alone. */
export function KeyStatusBadge({
  state,
  children,
  ...rest
}: { state: ChainState; children: React.ReactNode } & Omit<
  React.ComponentPropsWithoutRef<"span">,
  "className"
>) {
  const { icon: Icon, className, iconClassName } = APPEARANCE[state];
  return (
    <span
      {...rest}
      className={cn(
        "inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-xs font-medium",
        className,
      )}
    >
      <Icon aria-hidden="true" className={cn("size-3.5 shrink-0", iconClassName)} />
      {children}
    </span>
  );
}
