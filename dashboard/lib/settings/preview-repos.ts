import type { REPO_ACCESS_STATES, Role } from "@/lib/contracts";

import { reposOfRoles } from "./role-repos";

// Which repositories the Previews page lets an admin pick (docs/specs/previews.md §8.2). A preview
// clones through the git relay, which serves only a role's repositories and only with a deploy key
// the host accepts; and its pull requests reach us only through the GitHub App. So a repository can
// be picked only when it is in a role, its access is `ok`, and the App sees it.

export type RepoAccess = (typeof REPO_ACCESS_STATES)[number];

export type PreviewRepoChoice = {
  url: string;
  /** The roles that have the repository: its previews may run under any of them. */
  roles: string[];
  /** Why it cannot be picked, or null when it can. */
  blocked: string | null;
};

const ACCESS_PROBLEMS: Record<Exclude<RepoAccess, "ok">, string> = {
  none: "It has no deploy key on the machine yet.",
  unauthorized: "The host refused the deploy key: register it on the repository.",
  unreachable: "The machine could not reach the host to check the deploy key.",
};

/**
 * Every repository of the roles, once, in the order the roles list them, with whether it can be
 * picked. `access` is what the machine last reported per repository URL; `appRepos` the URLs the
 * GitHub App sees, as `https://github.com/<owner>/<name>.git` (lowercase, as webhooks match them).
 */
export function previewRepoChoices(
  roles: readonly Role[],
  access: Readonly<Record<string, RepoAccess | undefined>>,
  appRepos: readonly string[],
): PreviewRepoChoice[] {
  const seen = new Set(appRepos.map((url) => url.toLowerCase()));
  return reposOfRoles(roles).map(({ url, roles: repoRoles }) => {
    const reported = access[url];
    const blocked = !seen.has(url.toLowerCase())
      ? "The Podded GitHub App does not see this repository: add it to the App's repositories on GitHub."
      : reported === undefined
        ? "The machine has not reported its deploy key access yet."
        : reported === "ok"
          ? null
          : ACCESS_PROBLEMS[reported];
    return { url, roles: repoRoles, blocked };
  });
}
