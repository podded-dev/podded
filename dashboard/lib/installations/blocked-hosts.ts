import { z } from "zod";

import { type BlockedHost, blockedHostSchema, type WorkspaceSettings } from "@/lib/contracts";

// Blocked hosts as the Roles page shows them (#315): what the egress proxy refused each pod over the
// last 7 days, as the agent last reported it, per role. A blocked attempt is a request: an owner or
// admin allows the host for the role through the usual settings review, or dismisses it. Nothing is
// ever allowed without them.

/** One host a role's pods were refused: which pods, how often in all, and when last. */
export type BlockedHostRequest = {
  host: string;
  pods: string[];
  count: number;
  last: string;
  /** The latest settings allow it, but the machine has not applied them yet: still refused there. */
  allowedNotApplied?: true;
};

/** A host dismissed for a role, through the last time the page showed then. */
export type BlockedHostDismissal = { role: string; host: string; through: string };

/** The stored list (installations.blocked_hosts); an entry that does not read as one is left out. */
export function storedBlockedHosts(value: unknown): BlockedHost[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    const parsed = blockedHostSchema.safeParse(entry);
    return parsed.success ? [parsed.data] : [];
  });
}

/** The columns of blocked_host_dismissals that storedDismissals reads. */
export const DISMISSAL_COLUMNS = "role, host, dismissed_through";
/** Far more than one installation's roles and hosts: the agent reports at most 300 hosts. */
export const DISMISSALS_READ = 2000;

const dismissalRow = z.object({
  role: z.string(),
  host: z.string(),
  dismissed_through: z.string(),
});

/** The blocked_host_dismissals rows; a row that does not read as one is left out. */
export function storedDismissals(value: unknown): BlockedHostDismissal[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((row) => {
    const parsed = dismissalRow.safeParse(row);
    return parsed.success
      ? [{ role: parsed.data.role, host: parsed.data.host, through: parsed.data.dismissed_through }]
      : [];
  });
}

const allowedHosts = (settings: WorkspaceSettings | null, role: string) =>
  settings?.roles.find((candidate) => candidate.alias === role)?.egressHosts ?? [];

/**
 * The hosts each role's pods were refused, by role alias, the most recent first. A pod the settings no
 * longer have says nothing of a role, and a host the role allows in the settings the machine applied
 * (`applied`, null while it applied none) needs nothing more. One the latest settings allow but the
 * machine has not applied yet is still refused there: kept, marked so. A host dismissed for the role
 * stays hidden until a pod is refused it after the time it was dismissed through.
 */
export function blockedHostsByRole(
  settings: WorkspaceSettings,
  reported: readonly BlockedHost[],
  dismissals: readonly BlockedHostDismissal[],
  applied: WorkspaceSettings | null,
): Record<string, BlockedHostRequest[]> {
  const roleOf = new Map(settings.pods.map((pod) => [pod.id, pod.role]));
  const grouped = new Map<string, Map<string, BlockedHostRequest>>();
  for (const entry of reported) {
    const role = roleOf.get(entry.pod);
    if (role === undefined || allowedHosts(applied, role).includes(entry.host)) continue;
    const hosts = grouped.get(role) ?? new Map<string, BlockedHostRequest>();
    grouped.set(role, hosts);
    const request = hosts.get(entry.host);
    if (!request) {
      hosts.set(entry.host, {
        host: entry.host,
        pods: [entry.pod],
        count: entry.count,
        last: entry.last,
        ...(allowedHosts(settings, role).includes(entry.host) ? { allowedNotApplied: true } : {}),
      });
      continue;
    }
    if (!request.pods.includes(entry.pod)) request.pods = [...request.pods, entry.pod].sort();
    request.count += entry.count;
    if (Date.parse(entry.last) > Date.parse(request.last)) request.last = entry.last;
  }
  const byRole: Record<string, BlockedHostRequest[]> = {};
  for (const [role, hosts] of grouped) {
    const shown = [...hosts.values()]
      .filter(
        (request) =>
          !dismissals.some(
            (dismissal) =>
              dismissal.role === role &&
              dismissal.host === request.host &&
              Date.parse(request.last) <= Date.parse(dismissal.through),
          ),
      )
      .sort((a, b) => Date.parse(b.last) - Date.parse(a.last) || a.host.localeCompare(b.host));
    if (shown.length > 0) byRole[role] = shown;
  }
  return byRole;
}
