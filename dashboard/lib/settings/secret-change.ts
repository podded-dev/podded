import {
  type ApplicationSecret,
  boundHostsNotAllowed,
  type WorkspaceSettings,
} from "@/lib/contracts";

import { describeRiskyHost, RISKY_HOSTS, riskyHostsAdded } from "./risky-hosts";

// The settings an application secret's add, replace or remove on the Keys & access page saves (#301,
// ADR 17 §6): its public part, checked with the contract before anything is sealed, and what the
// review says before saving. The value is never part of them.

/** The hosts typed in the form, separated by spaces, commas or lines: lowercased and sorted. */
export function parseHosts(text: string): string[] {
  return text
    .split(/[\s,]+/)
    .filter(Boolean)
    .map((host) => host.toLowerCase())
    .sort();
}

/** A receiving role that does not allow all of a secret's bound hosts, and which it lacks. */
export type MissingHosts = { role: string; hosts: string[] };

export type SecretChange = {
  /** The settings with the secret; not checked yet (workspaceSettingsSchema does). */
  settings: WorkspaceSettings;
  /** The bound hosts each receiving role does not allow in the current settings. */
  missing: MissingHosts[];
  /** Hosts anyone can write to that the change binds the secret to or adds to a role (#304). */
  warnings: string[];
  /** Which pods restart (ADR 17 §3), or that none does. */
  notes: string[];
};

/**
 * `current` with `secret` added, or replacing the one of the same name in its place, which keeps its
 * placeholder (ADR 17 §5). A bound host a receiving role does not allow is never added silently: it is
 * in `missing`, and added to those roles' allowed hosts only when `addToRoles` (otherwise the contract
 * refuses the settings).
 */
export function withSecret(
  current: WorkspaceSettings,
  secret: ApplicationSecret,
  addToRoles: boolean,
): SecretChange {
  const before = current.applicationSecrets ?? [];
  const existing = before.find((candidate) => candidate.name === secret.name);
  // The same hosts in another order are no change: the settings copy keeps its own order.
  const saved = existing
    ? {
        ...secret,
        placeholder: existing.placeholder,
        boundHosts: sameHosts(existing.boundHosts, secret.boundHosts)
          ? existing.boundHosts
          : secret.boundHosts,
      }
    : secret;
  const missing = current.roles.flatMap((role) => {
    const hosts = secret.roles.includes(role.alias)
      ? boundHostsNotAllowed(secret.boundHosts, role.egressHosts)
      : [];
    return hosts.length > 0 ? [{ role: role.alias, hosts }] : [];
  });
  const roles = addToRoles
    ? current.roles.map((role) => {
        const add = missing.find((entry) => entry.role === role.alias)?.hosts ?? [];
        return add.length > 0 ? { ...role, egressHosts: [...role.egressHosts, ...add] } : role;
      })
    : current.roles;
  const applicationSecrets = existing
    ? before.map((candidate) => (candidate === existing ? saved : candidate))
    : [...before, saved];

  const addedToRoles = riskyHostsAdded(current.roles, roles);
  const warnings = [
    ...addedToRoles.map(describeRiskyHost),
    ...secret.boundHosts.flatMap((host) => {
      const reason = RISKY_HOSTS.get(host);
      return reason &&
        !existing?.boundHosts.includes(host) &&
        !addedToRoles.some((risky) => risky.host === host)
        ? [`${secret.name} is bound to ${host}: ${reason}.`]
        : [];
    }),
  ];

  return {
    settings: { ...current, roles, applicationSecrets },
    missing,
    warnings,
    notes: restartNotes(current, existing, saved),
  };
}

/** What a pod reads when it starts changes for a role that gains or loses the secret, and for all its
 * roles when its bound hosts change; a replaced value is the broker's only. */
function restartNotes(
  current: WorkspaceSettings,
  existing: ApplicationSecret | undefined,
  secret: ApplicationSecret,
): string[] {
  const hostsChanged = !existing || !sameHosts(existing.boundHosts, secret.boundHosts);
  const touched = current.roles
    .map((role) => role.alias)
    .filter((alias) => {
      const had = existing?.roles.includes(alias) ?? false;
      const has = secret.roles.includes(alias);
      return had !== has || (has && hostsChanged);
    });
  const restarting = touched.flatMap((alias) => {
    const pods = current.pods.filter((pod) => pod.role === alias).map((pod) => pod.id);
    return pods.length > 0 ? [`${alias} (${pods.join(", ")})`] : [];
  });
  if (restarting.length > 0) {
    return [
      `The pods of ${restarting.join(" and ")} restart, to get ${secret.name}'s placeholder and trust its bound hosts.`,
    ];
  }
  return existing && touched.length === 0
    ? ["Replacing the value restarts no pod: the machine gives the new one to the secret broker."]
    : [];
}

const sameHosts = (a: readonly string[], b: readonly string[]) =>
  [...a].sort().join(" ") === [...b].sort().join(" ");

/** `current` without the application secret `name`. */
export function withoutSecret(current: WorkspaceSettings, name: string): WorkspaceSettings {
  return {
    ...current,
    applicationSecrets: (current.applicationSecrets ?? []).filter((secret) => secret.name !== name),
  };
}
