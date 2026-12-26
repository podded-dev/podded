import { randomInt } from "node:crypto";

import type { Previews, PreviewsResponse } from "@/lib/contracts";

// Previews of pull requests (docs/specs/previews.md §5.4): their ids and hostnames, and which of them
// an installation should run now. Pure, so the rules are tested without a database.

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_LABEL = 63;
const MAX_HOSTNAME = 253;
const ID_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";

/** A repository as Contract 1 lists it: GitHub's `owner/name`, as the https clone address. */
export function repoUrlOf(fullName: string): string {
  return `https://github.com/${fullName.toLowerCase()}.git`;
}

/** GitHub's `owner/name` from a repository URL such as `https://github.com/acme/api.git`. */
export function repoNameOf(repoUrl: string): string {
  return new URL(repoUrl).pathname
    .replace(/^\/+/, "")
    .replace(/\/+$/, "")
    .replace(/\.git$/, "");
}

/** Where a preview's log is served (spec §6.9): `logs-<hostname label>.<domain>`. */
export function previewLogsUrl(hostname: string): string {
  const label = hostname.split(".")[0];
  return `https://logs-${label}.${hostname.slice(label.length + 1)}`;
}

/** A new preview id: `pv` and 10 of `a-z0-9`. */
export function newPreviewId(): string {
  let id = "pv";
  for (let i = 0; i < 10; i++) id += ID_ALPHABET[randomInt(ID_ALPHABET.length)];
  return id;
}

/**
 * Where reviewers open a pull request's preview: `pr-<n>-<slug>.<domain>`, the slug being the
 * repository's name in lowercase with anything outside a-z0-9 turned to `-`, cut so the label fits
 * 63 characters (and the hostname 253). `suffix` (2 hex) tells apart two repositories of an
 * installation whose labels would be the same.
 */
export function previewHostname(
  pr: number,
  repoUrl: string,
  domain: string,
  suffix?: string,
): string {
  const name = repoUrl
    .replace(/\/+$/, "")
    .split("/")
    .pop()!
    .replace(/\.git$/, "");
  const slug = name.toLowerCase().replace(/[^a-z0-9]/g, "-");
  const tail = suffix ? `-${suffix}` : "";
  const room = Math.min(MAX_LABEL, MAX_HOSTNAME - domain.length - 1) - tail.length;
  const label = `pr-${pr}-${slug}`.slice(0, room).replace(/-+$/, "");
  return `${label}${tail}.${domain}`;
}

/** A preview row as the wanted list needs it. `suspended`: its GitHub installation is suspended. */
export type PreviewRow = {
  id: string;
  repo_url: string;
  pr_number: number;
  head_sha: string;
  generation: number;
  hostname: string;
  pr_state: "open" | "draft" | "closed";
  stopped_by_user: boolean;
  last_push_at: string;
  suspended: boolean;
};

/**
 * The previews an installation should run now (Contract 2, GET /api/agent/previews): open, ready
 * pull requests of repositories in `previews.repos`, not stopped by a user, pushed within `ttlDays`,
 * the `maxRunning` most recently pushed. The others wait (queued) or are gone (expired, closed).
 * Settings without `previews` want none.
 */
export function wantedPreviews(
  rows: PreviewRow[],
  settings: Previews | undefined,
  now: Date,
): PreviewsResponse {
  if (!settings) return { previews: [] };
  // Rows keep GitHub's URL in lowercase; the agent gets the URL as the settings spell it, which is
  // the one its role (and the git relay) know.
  const repos = new Map(settings.repos.map((repo) => [repo.url.toLowerCase(), repo.url]));
  const oldest = now.getTime() - settings.ttlDays * DAY_MS;

  const hostnames = new Set<string>();
  const previews: PreviewsResponse["previews"] = [];
  const candidates = rows
    .filter(
      (row) =>
        row.pr_state === "open" &&
        !row.stopped_by_user &&
        !row.suspended &&
        repos.has(row.repo_url) &&
        Date.parse(row.last_push_at) > oldest,
    )
    .sort((a, b) => Date.parse(b.last_push_at) - Date.parse(a.last_push_at));

  for (const row of candidates) {
    if (previews.length === settings.maxRunning) break;
    const hostname = underDomain(row, settings.domain);
    // Two hostnames the same would make the agent refuse the whole answer: the later one waits.
    if (hostnames.has(hostname)) continue;
    hostnames.add(hostname);
    previews.push({
      id: row.id,
      repo: repos.get(row.repo_url)!,
      pr: row.pr_number,
      sha: row.head_sha,
      generation: row.generation,
      hostname,
    });
  }
  return { previews };
}

/** The kept label under the settings' domain, which may have changed since the row was made. */
function underDomain(row: PreviewRow, domain: string): string {
  const label = row.hostname.split(".")[0];
  const hostname = `${label}.${domain}`;
  return hostname.length <= MAX_HOSTNAME
    ? hostname
    : previewHostname(row.pr_number, row.repo_url, domain);
}
