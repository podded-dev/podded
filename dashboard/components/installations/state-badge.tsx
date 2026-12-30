import {
  CircleCheck,
  CircleDashed,
  CloudOff,
  LoaderCircle,
  TriangleAlert,
  type LucideIcon,
} from "lucide-react";

import type { DisplayState } from "@/lib/installation-state";
import { cn } from "@/lib/utils";

const APPEARANCE: Record<
  DisplayState,
  { label: string; icon: LucideIcon; className: string; iconClassName?: string }
> = {
  pending: {
    label: "Pending",
    icon: CircleDashed,
    className: "border-dashed text-muted-foreground",
  },
  connected: {
    label: "Connected",
    icon: CircleCheck,
    className: "border-emerald-600/25 bg-emerald-500/10 text-foreground",
    iconClassName: "text-emerald-600 dark:text-emerald-400",
  },
  applying: {
    label: "Applying",
    icon: LoaderCircle,
    className: "border-border text-foreground",
    iconClassName: "text-muted-foreground motion-safe:animate-spin",
  },
  error: {
    label: "Error",
    icon: TriangleAlert,
    className: "border-destructive/40 bg-destructive/10 text-foreground",
    iconClassName: "text-destructive",
  },
  offline: { label: "Offline", icon: CloudOff, className: "border-dashed text-muted-foreground" },
};

/** The state of an installation as one badge. Icon and wording both carry it, not colour alone. */
export function StateBadge({ state }: { state: DisplayState }) {
  const { label, icon: Icon, className, iconClassName } = APPEARANCE[state];
  return (
    <span
      data-state={state}
      className={cn(
        "inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-xs font-medium",
        className,
      )}
    >
      <Icon aria-hidden="true" className={cn("size-3.5 shrink-0", iconClassName)} />
      {label}
    </span>
  );
}
