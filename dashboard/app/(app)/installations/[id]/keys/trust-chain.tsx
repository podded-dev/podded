import {
  CircleAlert,
  CircleCheck,
  CircleDashed,
  TriangleAlert,
  type LucideIcon,
} from "lucide-react";
import { Fragment } from "react";

import type { ApplicationSecretStatus } from "@/lib/installations/application-secrets";
import type { MachineKeyState } from "@/lib/installations/machine-key";
import type { McpConnectionStatus } from "@/lib/installations/mcp-connections";
import type { ProviderKeyStatus } from "@/lib/installations/provider-key";
import type { RepoKeyStatus } from "@/lib/installations/repo-keys";
import { cn } from "@/lib/utils";

/** How a link of the chain stands: fine, needs someone, broken, or nothing to decide yet. */
export type ChainState = "ok" | "action" | "error" | "waiting";

export type ChainStep = { label: string; href: string; state: ChainState; detail: string };

/** The machine key in a few words: the one thing it needs, or that it is confirmed. */
export function machineKeyStep(state: MachineKeyState): { state: ChainState; detail: string } {
  if (state.status === "waiting") return { state: "waiting", detail: "waiting for the machine" };
  if (state.status === "not-reported") return { state: "action", detail: "no key reported" };
  if (state.alternating) return { state: "error", detail: "keys alternating" };
  if (state.pending.length === 1) return { state: "action", detail: "a key waits for a decision" };
  if (state.pending.length > 1)
    return { state: "action", detail: `${state.pending.length} keys wait for a decision` };
  if (state.confirmed) return { state: "ok", detail: "confirmed" };
  return { state: "action", detail: "every key dismissed" };
}

/** The provider key in a few words. A busy or failing provider is not the key's fault (#288). */
export function providerKeyStep(status: ProviderKeyStatus): { state: ChainState; detail: string } {
  switch (status.status) {
    case "no-gateway":
      return { state: "waiting", detail: "no gateway yet" };
    case "none":
      return { state: "action", detail: "not entered yet" };
    case "enter-again":
    case "destination-changed":
    case "older-version-refused":
      return { state: "action", detail: "enter it again" };
    case "removed":
      return { state: "action", detail: "removed" };
    case "set-on-machine":
      return status.destinationChanged
        ? { state: "action", detail: "set it again on the machine" }
        : { state: "ok", detail: "set on the machine" };
    case "saved": {
      const { test } = status;
      if (test?.result === "valid") return { state: "ok", detail: "tested valid" };
      if (test?.result === "unreachable")
        return { state: "action", detail: "provider unreachable" };
      if (test?.result === "refused" && test.http_status !== 429 && test.http_status < 500)
        return { state: "action", detail: "refused by the provider" };
      return { state: "ok", detail: status.inUse ? "in use, being tested" : "sealed, applying" };
    }
  }
}

/** The application secrets in a few words: how many someone has to enter, or that they are in use. */
export function applicationSecretsStep(statuses: readonly ApplicationSecretStatus[]): {
  state: ChainState;
  detail: string;
} {
  const toEnter = statuses.filter(
    (status) =>
      status.status === "no-value" ||
      status.status === "enter-again" ||
      status.status === "older-version-refused" ||
      (status.status === "set-on-machine" && status.boundHostsChanged),
  ).length;
  if (toEnter > 0) return { state: "action", detail: `${toEnter} to enter` };
  const applying = statuses.some((status) => status.status === "saved" && !status.inUse);
  return applying
    ? { state: "ok", detail: "sealed, applying" }
    : { state: "ok", detail: `${statuses.length} in use` };
}

/**
 * The MCP connections in a few words, over every pod and server: how many a developer has to
 * connect, again or for the first time, or that they are connected. A token kept for a server its
 * role no longer names (`unused`) counts for nothing: nobody has anything to do about it.
 */
export function mcpConnectionsStep(statuses: readonly McpConnectionStatus[]): {
  state: ChainState;
  detail: string;
} {
  const used = statuses.filter((status) => status.kind !== "unused");
  if (used.length === 0) return { state: "waiting", detail: "none in use" };
  const count = (kind: McpConnectionStatus["kind"]) =>
    used.filter((status) => status.kind === kind).length;
  const refused = count("problem");
  if (refused > 0) return { state: "error", detail: `${refused} to connect again` };
  const missing = count("not-connected");
  if (missing > 0) return { state: "action", detail: `${missing} of ${used.length} to connect` };
  if (count("waiting") > 0) return { state: "waiting", detail: "waiting on the machine" };
  return { state: "ok", detail: `${used.length} connected` };
}

/** The deploy keys in a few words: how many work, or how many someone has to register. */
export function repositoriesStep(statuses: readonly RepoKeyStatus[]): {
  state: ChainState;
  detail: string;
} {
  if (statuses.length === 0) return { state: "waiting", detail: "no repositories yet" };
  const attention = statuses.filter((status) =>
    ["unauthorized", "unreachable", "older-agent-no-key"].includes(status),
  ).length;
  if (attention === 1)
    return { state: "action", detail: `1 of ${statuses.length} needs attention` };
  if (attention > 1)
    return { state: "action", detail: `${attention} of ${statuses.length} need attention` };
  if (statuses.every((status) => status === "ok"))
    return { state: "ok", detail: `${statuses.length} working` };
  return { state: "waiting", detail: "waiting on the machine" };
}

const APPEARANCE: Record<ChainState, { icon: LucideIcon; className: string }> = {
  ok: { icon: CircleCheck, className: "text-emerald-600 dark:text-emerald-400" },
  action: {
    icon: CircleAlert,
    className: "text-amber-600 dark:text-amber-400 motion-safe:animate-pulse",
  },
  error: { icon: TriangleAlert, className: "text-destructive" },
  waiting: { icon: CircleDashed, className: "text-muted-foreground" },
};

/**
 * The page in one line: machine key, then what is sealed to it (the provider key, the application
 * secrets, each developer's MCP connections), then the deploy keys —
 * each with what it needs, each a link to its section. Icon and wording both carry the state,
 * not colour alone.
 */
export function TrustChain({ steps }: { steps: readonly ChainStep[] }) {
  return (
    <nav aria-label="Keys at a glance" className="mb-8">
      <ol className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-3">
        {steps.map((step, i) => {
          const { icon: Icon, className } = APPEARANCE[step.state];
          return (
            <Fragment key={step.href}>
              {i > 0 ? (
                <span aria-hidden="true" className="bg-border hidden h-px w-6 flex-none sm:block" />
              ) : null}
              <li className="min-w-0 sm:flex-1">
                <a
                  href={step.href}
                  data-state={step.state}
                  className="bg-card hover:border-ring/40 focus-visible:ring-ring/50 flex items-center gap-2.5 rounded-xl border px-3.5 py-2.5 outline-none focus-visible:ring-3"
                >
                  <Icon aria-hidden="true" className={cn("size-4 flex-none", className)} />
                  <span className="truncate text-sm font-medium">{step.label}</span>
                  <span className="text-muted-foreground ml-auto truncate text-xs">
                    {step.detail}
                  </span>
                </a>
              </li>
            </Fragment>
          );
        })}
      </ol>
    </nav>
  );
}
