import {
  ChevronDown,
  CircleCheck,
  CircleDashed,
  LoaderCircle,
  TriangleAlert,
  type LucideIcon,
} from "lucide-react";

import { InstallCommandBox } from "@/app/(app)/installations/new/install-command-box";
import type { PodState } from "@/lib/contracts";
import { sshCommand, sshConfigEntry, type ReportedPod } from "@/lib/installations/pods";
import { cn } from "@/lib/utils";

/**
 * The command an administrator runs on the machine to export its audit log (#154), agent actions and MCP
 * calls included.
 */
export const AUDIT_EXPORT_COMMAND =
  "sudo python3 /opt/private-ai/agent/private_ai_agent.py audit export --since YYYY-MM-DD";

// The same looks as an installation's StateBadge, so "ready" and "failed" read alike on both.
const STATE: Record<
  PodState,
  { label: string; icon: LucideIcon; className: string; iconClassName?: string }
> = {
  creating: {
    label: "Creating",
    icon: LoaderCircle,
    className: "border-border text-foreground",
    iconClassName: "text-muted-foreground motion-safe:animate-spin",
  },
  ready: {
    label: "Ready",
    icon: CircleCheck,
    className: "border-emerald-600/25 bg-emerald-500/10 text-foreground",
    iconClassName: "text-emerald-600 dark:text-emerald-400",
  },
  failed: {
    label: "Failed",
    icon: TriangleAlert,
    className: "border-destructive/40 bg-destructive/10 text-foreground",
    iconClassName: "text-destructive",
  },
  stopped: {
    label: "Stopped",
    icon: CircleDashed,
    className: "border-dashed text-muted-foreground",
  },
};

/** A pod's state as one badge. Icon and wording both carry it, not colour alone. */
function PodStateBadge({ state }: { state: PodState }) {
  const { label, icon: Icon, className, iconClassName } = STATE[state];
  return (
    <span
      data-state={state}
      className={cn(
        "inline-flex items-center gap-1.5 self-center rounded-md border px-2 py-0.5 text-xs font-medium",
        className,
      )}
    >
      <Icon aria-hidden="true" className={cn("size-3.5 shrink-0", iconClassName)} />
      {label}
    </span>
  );
}

/**
 * The pods of a workspace installation as its agent last reported them, on the Overview page: one
 * row per pod with its state, how many tool calls its AI agent made over 7 days (#316), and how many
 * calls the MCP relay made for it, with the blocked ones (#349). A row opens on what a developer needs to connect: the `ssh` command, an SSH config entry for editors,
 * and the host key's fingerprint to compare with the one `ssh` shows on the first connection. What
 * each call was stays on the machine, in its audit log; how to export it is below the list, closed
 * until asked for. The dashboard only shows them: it never connects to the machine.
 */
export function PodsBlock({
  pods,
}: {
  /** The reported pods, or null when the machine has not reported them. */
  pods: ReportedPod[] | null;
}) {
  return (
    <section aria-labelledby="pods-heading" className="max-w-3xl space-y-4">
      <h2 id="pods-heading" className="text-lg font-semibold tracking-tight">
        Pods
      </h2>
      {pods === null ? (
        <p className="text-muted-foreground text-sm">
          The machine has not reported its pods yet. They appear here once the machine is connected
          and runs an up-to-date agent.
        </p>
      ) : pods.length === 0 ? (
        <p className="text-muted-foreground text-sm">No pods on this machine.</p>
      ) : (
        <>
          <ul className="divide-y rounded-xl border">
            {pods.map((pod) => (
              <PodItem key={pod.id} pod={pod} />
            ))}
          </ul>
          <details className="group text-sm">
            <summary
              className={`${SUMMARY} text-muted-foreground hover:text-foreground w-fit rounded-md`}
            >
              Export what each agent did
              <ChevronDown aria-hidden="true" className={CHEVRON} />
            </summary>
            <div className="text-muted-foreground mt-2 space-y-2">
              <p>
                What each agent action was, the command it ran or the file it wrote, stays on the
                machine, in its audit log, with every connection, git operation and MCP call (its
                service, tool and outcome, never its arguments or its result). An administrator
                exports a period there, from its first day (UTC):
              </p>
              <InstallCommandBox
                command={AUDIT_EXPORT_COMMAND}
                label="Copy the audit export command"
              />
            </div>
          </details>
        </>
      )}
    </section>
  );
}

const SUMMARY =
  "flex cursor-pointer list-none items-center gap-1.5 outline-none focus-visible:ring-ring/50 focus-visible:ring-3 [&::-webkit-details-marker]:hidden";
const CHEVRON = "size-4 shrink-0 transition-transform group-open:rotate-180";

function PodItem({ pod }: { pod: ReportedPod }) {
  const headingId = `pod-${pod.id}`;
  const summary = (
    <div className="min-w-0 flex-1 space-y-0.5">
      <div className="flex flex-wrap items-baseline gap-x-3">
        <h3 id={headingId} className="font-medium">
          {pod.id}
        </h3>
        <PodStateBadge state={pod.state} />
        {pod.reason ? <span className="text-muted-foreground">{pod.reason}</span> : null}
      </div>
      {pod.budget_reached ? (
        <p className="text-destructive font-medium">
          Spend limit reached: its role&apos;s limit on the model gateway has stopped its model
          requests until the period renews.
        </p>
      ) : null}
      <p className="text-muted-foreground">{describeActions(pod.actions)}</p>
      <p className="text-muted-foreground">{describeMcpCalls(pod.mcp)}</p>
    </div>
  );
  return (
    <li aria-labelledby={headingId} className="text-sm">
      {pod.ssh ? (
        <details className="group">
          <summary className={`${SUMMARY} hover:bg-muted/50 gap-3 px-4 py-3`}>
            {summary}
            <span className="inline-flex shrink-0 items-center gap-1 font-medium">
              Connect
              <ChevronDown aria-hidden="true" className={CHEVRON} />
            </span>
          </summary>
          <div className="space-y-2 border-t border-dashed px-4 py-3">
            <InstallCommandBox
              command={sshCommand(pod.ssh)}
              label={`Copy the SSH command of ${pod.id}`}
            />
            <p className="text-muted-foreground">
              On the first connection, check that ssh shows this ED25519 key fingerprint:
            </p>
            <code className="bg-muted block rounded px-1.5 py-0.5 break-all">
              {pod.ssh.fingerprint}
            </code>
            <p className="text-muted-foreground pt-2">
              For VS Code Remote-SSH or Orca, add this to <code>~/.ssh/config</code> and connect to{" "}
              <code>{pod.id}</code>:
            </p>
            <InstallCommandBox
              command={sshConfigEntry(pod.id, pod.ssh)}
              label={`Copy the SSH config entry of ${pod.id}`}
            />
          </div>
        </details>
      ) : (
        <div className="space-y-0.5 px-4 py-3">
          {summary}
          <p className="text-muted-foreground">
            No SSH address yet: it appears once the pod is created and the machine reports it.
          </p>
        </div>
      )}
    </li>
  );
}

/** A UTC time to the second (`2026-12-29T09:00:01Z`) to the minute, the same for every viewer. */
function utcMinute(time: string): string {
  return `${time.slice(0, 10)} ${time.slice(11, 16)} UTC`;
}

function describeActions(actions: ReportedPod["actions"]): string {
  if (!actions) return "No agent action recorded in the last 7 days.";
  const count = `${actions.count} agent action${actions.count === 1 ? "" : "s"}`;
  const tool = actions.tool ? ` ${actions.tool}` : "";
  return `${count} in the last 7 days, the last one${tool} at ${utcMinute(actions.last)}.`;
}

function describeMcpCalls(calls: ReportedPod["mcp"]): string {
  if (!calls) return "No MCP call in the last 7 days.";
  const count = `${calls.count} MCP call${calls.count === 1 ? "" : "s"}`;
  const blocked = calls.blocked === 0 ? "none blocked" : `${calls.blocked} of them blocked`;
  const tool = calls.tool ? ` ${calls.tool}` : "";
  return `${count} in the last 7 days, ${blocked}, the last one ${calls.server}${tool} at ${utcMinute(calls.last)}.`;
}
