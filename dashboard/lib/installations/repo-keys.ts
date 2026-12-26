import { z } from "zod";

import { type Role, repoStatusSchema } from "@/lib/contracts";
import { type RoleRepo, reposOfRoles } from "@/lib/settings/role-repos";

// Each repository of the roles with its deploy key as the machine last reported it (ADR 8), for the
// Keys & access page: whether the host accepts the key, and how to register its public half.

/** A repository's deploy key as the machine's agent last reported it (Contract 2 `repos`). */
export type ReportedRepo = z.infer<typeof repoStatusSchema>;

/**
 * What a loader reads from installations.repos: the reported repositories, or null when there are
 * none yet or the value no longer matches the contract (then every repository is waiting for the
 * machine, never an error).
 */
export function storedRepos(value: unknown): ReportedRepo[] | null {
  const parsed = z.array(repoStatusSchema).safeParse(value);
  return parsed.success ? parsed.data : null;
}

/**
 * The host's answer to the key (Contract 2 `access`); for an older agent that only says whether the
 * key is on the machine, `older-agent-key` or `older-agent-no-key` (such an agent makes no key
 * itself); and `waiting` for a repository the machine has not reported yet.
 */
export type RepoKeyStatus =
  | "ok"
  | "unauthorized"
  | "unreachable"
  | "none"
  | "older-agent-key"
  | "older-agent-no-key"
  | "waiting";

export type RepoKeyRow = RoleRepo & {
  status: RepoKeyStatus;
  /** The key's public half; null when not reported, or for a key brought with `git-key add`. */
  publicKey: string | null;
};

function statusOf(repo: ReportedRepo | undefined): RepoKeyStatus {
  if (!repo) return "waiting";
  if (repo.access) return repo.access;
  return repo.key_present ? "older-agent-key" : "older-agent-no-key";
}

/**
 * Every repository of the roles, once, in the order the roles list them, with its key as `reported`
 * (null: nothing reported yet). A reported repository no role uses any more is left out.
 */
export function repoKeyRows(
  roles: readonly Role[],
  reported: readonly ReportedRepo[] | null,
): RepoKeyRow[] {
  const byUrl = new Map((reported ?? []).map((repo) => [repo.url, repo]));
  return reposOfRoles(roles).map((repo) => {
    const report = byUrl.get(repo.url);
    return { ...repo, status: statusOf(report), publicKey: report?.public_key ?? null };
  });
}

/** A host whose page for adding a deploy key we can link to. */
export type KeyHost = "github" | "gitlab";

/** What the steps say about each host we link to: its name, its page, and its write checkbox. */
export const KEY_HOSTS: Record<
  KeyHost,
  { name: string; keyPage: (path: string) => string; linkText: string; writeCheckbox: string }
> = {
  github: {
    name: "GitHub",
    keyPage: (path) => `https://github.com/${path}/settings/keys/new`,
    linkText: "open the repository's deploy keys",
    writeCheckbox: "Allow write access",
  },
  gitlab: {
    name: "GitLab",
    keyPage: (path) => `https://gitlab.com/${path}/-/settings/repository#js-deploy-keys-settings`,
    linkText: "open the project's repository settings (Deploy keys)",
    writeCheckbox: "Grant write permissions to this key",
  },
};

// Exactly `https://<host>/<owner>/<name>`, once a trailing slash and `.git` are taken off: anything
// else (a port, a subgroup, a deeper path) gets no link rather than a wrong one.
const CLEAN_REPO_URL =
  /^https:\/\/(github\.com|gitlab\.com)\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/;

/** The host's page for adding a deploy key to the repository, or null when none can be built. */
export function deployKeyLink(url: string): { host: KeyHost; href: string } | null {
  const match = CLEAN_REPO_URL.exec(url.replace(/\/$/, "").replace(/\.git$/, ""));
  if (!match) return null;
  const [, domain, owner, name] = match;
  const host: KeyHost = domain === "github.com" ? "github" : "gitlab";
  return { host, href: KEY_HOSTS[host].keyPage(`${owner}/${name}`) };
}
