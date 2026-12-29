import type { BlockedHost, WorkspaceSettings } from "@/lib/contracts";
import { getDisplayState, type StoredInstallationState } from "@/lib/installation-state";
import { type BlockedHostDismissal, blockedHostsByRole } from "@/lib/installations/blocked-hosts";
import { formatLastSeen } from "@/lib/installations/format";
import { machineKeyState, type StoredMachineKey } from "@/lib/installations/machine-key";
import type { ReportedPod } from "@/lib/installations/pods";
import {
  destinationOf,
  providerKeyProblem,
  providerKeyView,
  type ReportedSecrets,
  type StoredProviderKey,
} from "@/lib/installations/provider-key";
import { installationRelease } from "@/lib/installations/release";
import { type ReportedRepo, repoKeyRows } from "@/lib/installations/repo-keys";
import type { Selfcheck } from "@/lib/installations/summarize-selfcheck";

// What on an installation waits for someone (#23). The Overview's list, the numbers in the menu and the
// one in the installations list all come from attentionItems, so they cannot disagree. It only repeats
// what the machine reported and what the dashboard stores: nothing here is checked by the dashboard.

/** What the list is worked out from, as the dashboard stores it for one installation. */
export type AttentionFacts = {
  id: string;
  /** Revoked, archived or not: the machine can no longer report, so nothing on it waits for anyone. */
  revoked: boolean;
  state: StoredInstallationState;
  lastSeenAt: string | null;
  /** The newest status report, or null when there is none. */
  report: {
    error: { code: string; message?: string } | null;
    selfcheck: Selfcheck | null;
  } | null;
  release: {
    running: string | null;
    offered: string | null;
    target: string | null;
    targetAt: string | null;
  };
  /** The newest settings saved, and the ones the machine applied; null in chat mode or when none. */
  settings: WorkspaceSettings | null;
  applied: WorkspaceSettings | null;
  pods: ReportedPod[] | null;
  repos: ReportedRepo[] | null;
  machineKeys: readonly StoredMachineKey[];
  providerKey: StoredProviderKey | null;
  reportedSecrets: ReportedSecrets | null;
  blockedHosts: readonly BlockedHost[];
  dismissals: readonly BlockedHostDismissal[];
};

export type AttentionKind =
  | "offline"
  | "settings-failed"
  | "update-failed"
  | "lockdown-off"
  | "selfcheck-failed"
  | "pod-failed"
  | "machine-key"
  | "provider-key"
  | "repository"
  | "blocked-hosts"
  | "spend-limit"
  | "update";

/**
 * One line of the list: what is wrong, in plain words, and where it is fixed. `things` is how many
 * hosts or keys the line stands for, when it can be more than one.
 */
export type AttentionItem = {
  kind: AttentionKind;
  text: string;
  href: string;
  things?: number;
};

/** The numbers shown away from the list: on the installation, on Roles and on Keys & access. */
export type AttentionCounts = { problems: number; blockedHosts: number; keys: number };

const KEY_KINDS: readonly AttentionKind[] = ["machine-key", "provider-key", "repository"];

/** The list as numbers. `problems` is its lines but the update, which is no problem. */
export function attentionCounts(items: readonly AttentionItem[]): AttentionCounts {
  const things = (kinds: readonly AttentionKind[]) =>
    items
      .filter((item) => kinds.includes(item.kind))
      .reduce((sum, item) => sum + (item.things ?? 1), 0);
  return {
    problems: items.filter((item) => item.kind !== "update").length,
    blockedHosts: things(["blocked-hosts"]),
    keys: things(KEY_KINDS),
  };
}

/** Everything on an installation that waits for someone, in the order the Overview lists it. */
export function attentionItems(facts: AttentionFacts, now: Date): AttentionItem[] {
  // Pending is an installation no machine was ever connected to.
  if (facts.revoked || facts.state === "pending") return [];
  const at = (path: string) => `/installations/${facts.id}${path}`;
  return [
    ...machineItems(facts, at, now),
    ...selfcheckItems(facts, at),
    ...failedPodItems(facts, at),
    ...machineKeyItems(facts, at),
    ...providerKeyItems(facts, at),
    ...repositoryItems(facts, at),
    ...blockedHostItems(facts, at),
    ...spendLimitItems(facts, at),
    ...updateItems(facts, at),
  ];
}

type At = (path: string) => string;

function machineItems({ state, lastSeenAt, report }: AttentionFacts, at: At, now: Date) {
  const items: AttentionItem[] = [];
  const display = getDisplayState({ state, last_seen_at: lastSeenAt }, now);
  if (display === "offline") {
    // Enrolling counts as seen, and is not a report.
    const since =
      report === null || lastSeenAt === null
        ? "it has not reported yet"
        : `it last reported ${formatLastSeen(lastSeenAt, now).toLowerCase()}`;
    items.push({
      kind: "offline",
      text: `The machine is offline: ${since}.`,
      href: at("#timeline-heading"),
    });
  }
  if (display === "error") {
    const { code, message } = report?.error ?? {};
    const reason = message ?? code;
    // The agent reports a release it could not install the same way, under codes of its own (ADR 9).
    items.push(
      code?.startsWith("update_")
        ? {
            kind: "update-failed",
            text: sentence("The machine reported that its update failed", reason),
            href: at("#release-heading"),
          }
        : {
            kind: "settings-failed",
            text: sentence("The machine reported that its last settings failed to apply", reason),
            href: at("/history#versions"),
          },
    );
  }
  return items;
}

function selfcheckItems({ report }: AttentionFacts, at: At) {
  const items: AttentionItem[] = [];
  const selfcheck = report?.selfcheck;
  const href = at("#selfcheck-heading");
  if (selfcheck && !selfcheck.lockdown_enabled) {
    items.push({
      kind: "lockdown-off",
      text: "The machine reported that its network lockdown is off.",
      href,
    });
  }
  if (selfcheck && selfcheck.failed > 0) {
    items.push({
      kind: "selfcheck-failed",
      text: `The machine reported that ${plural(selfcheck.failed, "self-check")} failed.`,
      href,
    });
  }
  return items;
}

/** The pods to say something of: one the settings no longer have is being deleted by the machine. */
function keptPods({ pods, settings }: AttentionFacts) {
  return (pods ?? []).filter(
    (reported) => !settings || settings.pods.some((pod) => pod.id === reported.id),
  );
}

function failedPodItems(facts: AttentionFacts, at: At): AttentionItem[] {
  return keptPods(facts)
    .filter((pod) => pod.state === "failed")
    .map((pod) => ({
      kind: "pod-failed",
      text: sentence(`The machine reported that the pod ${pod.id} failed`, pod.reason),
      href: at(`/pods#pod-${pod.id}`),
    }));
}

function machineKeyItems(facts: AttentionFacts, at: At): AttentionItem[] {
  const state = keysState(facts);
  if (state.status !== "reported" || state.pending.length === 0) return [];
  const waiting = state.pending.length;
  const text =
    waiting > 1
      ? `${waiting} machine keys wait to be confirmed.`
      : state.confirmed
        ? "The machine reported a new key, which waits to be confirmed."
        : "The machine's key waits to be confirmed.";
  return [{ kind: "machine-key", text, href: at("/keys#keys-machine-key"), things: waiting }];
}

function providerKeyItems(facts: AttentionFacts, at: At): AttentionItem[] {
  const gateway = facts.settings?.gateway;
  const { status } = providerKeyView({
    gatewayHost: gateway ? destinationOf(gateway.baseUrl) : null,
    stored: facts.providerKey,
    // Only tells a key saved before keys were sealed from none, which the provider was never asked about.
    legacy: false,
    machineKey: keysState(facts),
    reported: facts.reportedSecrets,
  });
  const found = providerKeyProblem(status);
  if (!found) return [];
  const text =
    found.problem === "refused"
      ? `The provider refused its key: ${found.host} answered HTTP ${found.httpStatus}.`
      : `The machine reported that it cannot reach the provider, ${found.host}.`;
  return [{ kind: "provider-key", text, href: at("/keys#keys-provider-key") }];
}

function repositoryItems({ settings, repos }: AttentionFacts, at: At): AttentionItem[] {
  return repoKeyRows(settings?.roles ?? [], repos).flatMap(({ url, status }) => {
    const name = url.replace(/^https:\/\//, "").replace(/\.git$/, "");
    const text =
      status === "none" || status === "older-agent-no-key"
        ? `The repository ${name} has no deploy key yet.`
        : status === "unauthorized"
          ? `The repository ${name}: its host refused the machine's deploy key.`
          : null;
    return text ? [{ kind: "repository", text, href: at("/keys#keys-repositories") }] : [];
  });
}

function blockedHostItems(facts: AttentionFacts, at: At): AttentionItem[] {
  const { settings, blockedHosts, dismissals, applied } = facts;
  if (!settings) return [];
  const byRole = blockedHostsByRole(settings, blockedHosts, dismissals, applied);
  return settings.roles.flatMap(({ alias }) => {
    // One the latest settings allow waits for the machine, not for someone.
    const waiting = (byRole[alias] ?? []).filter((request) => !request.allowedNotApplied).length;
    if (waiting === 0) return [];
    const them = waiting === 1 ? "it" : "them";
    return [
      {
        kind: "blocked-hosts",
        text: `${plural(waiting, "blocked host")} for the role ${alias}: allow or dismiss ${them}.`,
        href: at(`/roles#blocked-${alias}`),
        things: waiting,
      },
    ];
  });
}

/** The machine keys' state; who confirmed one is only shown on the Keys & access page. */
const keysState = ({ machineKeys, lastSeenAt }: AttentionFacts) =>
  machineKeyState(machineKeys, lastSeenAt, null);

function spendLimitItems(facts: AttentionFacts, at: At): AttentionItem[] {
  return keptPods(facts)
    .filter((pod) => pod.budget_reached)
    .map((pod) => {
      const role = facts.settings?.pods.find((candidate) => candidate.id === pod.id)?.role;
      return {
        kind: "spend-limit",
        text: `The pod ${pod.id} reached its spend limit on the model gateway.`,
        href: at(role ? `/roles#role-${role}` : "/roles"),
      };
    });
}

/** Not a problem, so last. Once this very release was asked for, it waits for the machine. */
function updateItems({ release, report }: AttentionFacts, at: At): AttentionItem[] {
  if (report === null) return [];
  const { behind, offered, pending } = installationRelease(release);
  if (!behind || pending?.version === offered) return [];
  return [
    {
      kind: "update",
      text: `An update is available: release ${offered}.`,
      href: at("#release-heading"),
    },
  ];
}

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

/** "What happened: why.", with one full stop whether or not the machine's own words end with one. */
function sentence(what: string, why: string | null | undefined): string {
  return why ? `${what}: ${why.replace(/\.$/, "")}.` : `${what}.`;
}
