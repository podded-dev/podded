import type { Role } from "@/lib/contracts";

/** A repository of the roles, with the roles that use it and the strongest access they ask for. */
export type RoleRepo = { url: string; roles: string[]; access: "read" | "write" };

/** Every repository of the roles, once, in the order the roles list them. */
export function reposOfRoles(roles: readonly Role[]): RoleRepo[] {
  const repos = new Map<string, RoleRepo>();
  for (const role of roles) {
    for (const { url, access } of role.repos) {
      const existing = repos.get(url);
      if (!existing) {
        repos.set(url, { url, roles: [role.alias], access });
        continue;
      }
      existing.roles.push(role.alias);
      if (access === "write") existing.access = "write";
    }
  }
  return [...repos.values()];
}
