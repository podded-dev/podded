import { boundHostsNotAllowed, type WorkspaceSettings } from "@/lib/contracts";

/**
 * The rest of `settings` once the roles editor changed its roles (#303, ADR 17 §6). The pods and
 * application secrets of a role renamed from `renamed.from` to `renamed.to` follow it. Each secret is
 * then given only to roles that still exist and still allow all its bound hosts: a change to the
 * roles only ever narrows who receives a secret, and keeps the secret itself, even with no role
 * left. `notes` says, for the confirmation, what that did to the secrets.
 */
export function followRoles(
  settings: WorkspaceSettings,
  renamed: { from: string; to: string } | null,
): { settings: WorkspaceSettings; notes: string[] } {
  const rename = (alias: string) => (renamed && alias === renamed.from ? renamed.to : alias);
  const pods = renamed
    ? settings.pods.map((pod) => ({ ...pod, role: rename(pod.role) }))
    : settings.pods;
  if (!settings.applicationSecrets) return { settings: { ...settings, pods }, notes: [] };

  const notes: string[] = [];
  const allowed = new Map(settings.roles.map((role) => [role.alias, role.egressHosts]));
  const applicationSecrets = settings.applicationSecrets.map((secret) => {
    // A name another role already has is listed once, so the only problem left is the one the form
    // shows: the name is used twice.
    const roles = [...new Set(secret.roles.map(rename))].filter((alias) => {
      const hosts = allowed.get(alias);
      if (!hosts) {
        notes.push(`The role "${alias}" is deleted, so it no longer receives ${secret.name}.`);
        return false;
      }
      const missing = boundHostsNotAllowed(secret.boundHosts, hosts);
      if (missing.length > 0) {
        notes.push(
          `The role "${alias}" no longer receives ${secret.name}: it is bound to ${missing.join(", ")}, which the role no longer allows.`,
        );
        return false;
      }
      return true;
    });
    return { ...secret, roles };
  });
  const kept = applicationSecrets
    .filter((secret) => renamed && secret.roles.includes(renamed.to))
    .map((secret) => secret.name);
  if (renamed && kept.length > 0) {
    notes.unshift(
      `The role "${renamed.from}" is renamed "${renamed.to}": it still receives ${kept.join(", ")}.`,
    );
  }
  return { settings: { ...settings, pods, applicationSecrets }, notes };
}
