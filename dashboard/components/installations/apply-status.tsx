import {
  CircleCheck,
  CircleDashed,
  Clock,
  LoaderCircle,
  TriangleAlert,
  type LucideIcon,
} from "lucide-react";

import type { DisplayState, StoredInstallationState } from "@/lib/installation-state";
import { cn } from "@/lib/utils";

export type ApplyStatusProps = {
  /** The newest settings version saved for the installation, or null when none was saved yet. */
  desiredVersion: number | null;
  /** The version the agent reports having applied, or null when it has applied none. */
  appliedVersion: number | null;
  /**
   * What the agent last reported (the stored state), or "offline" when it has gone silent. Pass the
   * result of getDisplayState() to get the offline case right: an offline installation is described
   * only by how far behind the saved settings are, never as "applying" or "failed" (stale news).
   */
  state: StoredInstallationState | Extract<DisplayState, "offline">;
  /** The agent's error, used only while `state` is "error". */
  error: { code: string; message?: string } | null;
};

type Kind = "up-to-date" | "pending" | "applying" | "failed" | "none";

export type ApplyStatusDescription = { kind: Kind; text: string; errorMessage?: string };

/** What to say about the gap between the settings saved and the settings applied. */
export function describeApplyStatus({
  desiredVersion,
  appliedVersion,
  state,
  error,
}: ApplyStatusProps): ApplyStatusDescription {
  if (state === "error") {
    return {
      kind: "failed",
      text: error ? `Failed: ${error.code}` : "Failed",
      errorMessage: error?.message,
    };
  }
  if (state === "applying") {
    return {
      kind: "applying",
      text: desiredVersion === null ? "Applying settings" : `Applying version ${desiredVersion}`,
    };
  }
  if (desiredVersion === null) return { kind: "none", text: "No settings saved yet" };
  // Restoring an old version saves a new, higher one, so an agent is never ahead of the saved
  // settings. If a row ever says so, the machine has at least what was saved: not "pending".
  if (appliedVersion !== null && appliedVersion >= desiredVersion) {
    return { kind: "up-to-date", text: `Up to date (v${appliedVersion})` };
  }
  return { kind: "pending", text: `Version ${desiredVersion} pending` };
}

// Every status has its own icon as well as its own wording, so none of them depends on being able
// to tell colours apart. The text stays neutral even for a failure (red text on a light red tint is
// close to the contrast limit); the icon and border carry the colour.
const APPEARANCE: Record<Kind, { icon: LucideIcon; className: string; iconClassName?: string }> = {
  "up-to-date": { icon: CircleCheck, className: "border-border text-foreground" },
  pending: { icon: Clock, className: "border-dashed text-muted-foreground" },
  applying: {
    icon: LoaderCircle,
    className: "border-border text-foreground",
    iconClassName: "motion-safe:animate-spin",
  },
  failed: {
    icon: TriangleAlert,
    className: "border-destructive/40 bg-destructive/10 text-foreground",
    iconClassName: "text-destructive",
  },
  none: { icon: CircleDashed, className: "border-dashed text-muted-foreground" },
};

export function ApplyStatus(props: ApplyStatusProps) {
  const { kind, text, errorMessage } = describeApplyStatus(props);
  const { icon: Icon, className, iconClassName } = APPEARANCE[kind];

  return (
    <span
      data-status={kind}
      // The agent's message can be 200 characters, so it is not in the row: sighted mouse users get
      // it on hover, screen readers get it as hidden text. The detail page shows it in full.
      title={errorMessage}
      className={cn(
        "inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-xs font-medium",
        className,
      )}
    >
      <Icon aria-hidden="true" className={cn("size-3.5 shrink-0", iconClassName)} />
      <span>{text}</span>
      {errorMessage ? <span className="sr-only">. {errorMessage}</span> : null}
    </span>
  );
}
