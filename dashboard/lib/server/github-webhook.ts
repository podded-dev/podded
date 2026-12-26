import "server-only";

import { createHmac, timingSafeEqual } from "node:crypto";

import { z } from "zod";

import { repoUrlOf } from "@/lib/previews";

// What the webhook takes from GitHub (docs/specs/previews.md §4.2, §4.4): the signature check, and
// the few fields of an event that previews need. The event itself is never stored: only what
// extractGitHubEvent returns, which is a pull request's repository, number, title, head branch, head
// commit, state and timestamps, never its description, comments, author, diff or file names.

/** True when `header` is GitHub's `sha256=` HMAC of the raw body under the webhook secret. */
export function verifySignature(secret: string, body: string, header: string | null): boolean {
  const match = /^sha256=([0-9a-f]{64})$/.exec(header ?? "");
  if (!match) return false;
  const expected = createHmac("sha256", secret).update(body).digest();
  return timingSafeEqual(expected, Buffer.from(match[1], "hex"));
}

/** A pull request as it is now. Eligibility (no bot, no fork) is decided here, drafts later. */
export type PullRequestEvent = {
  kind: "pull_request";
  installationId: number;
  repoUrl: string;
  number: number;
  title: string;
  headBranch: string;
  headSha: string;
  state: "open" | "draft" | "closed";
  openedAt: string;
  updatedAt: string;
};

export type InstallationEvent = {
  kind: "installation";
  action: "deleted" | "suspend" | "unsuspend";
  installationId: number;
};

export type RepositoriesRemovedEvent = {
  kind: "repositories_removed";
  installationId: number;
  repoUrls: string[];
};

export type GitHubEvent = PullRequestEvent | InstallationEvent | RepositoriesRemovedEvent;

/** pull_request actions that change what a preview runs or whether it is wanted. */
const PULL_REQUEST_ACTIONS = new Set([
  "opened",
  "reopened",
  "ready_for_review",
  "synchronize",
  "edited",
  "converted_to_draft",
  "closed",
]);
const MAX_TITLE = 300;
const MAX_BRANCH = 255;

const installationId = z.object({ id: z.number().int().positive() });
const fullName = z.string().regex(/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/);

const pullRequestPayload = z.object({
  action: z.string(),
  installation: installationId,
  pull_request: z.object({
    number: z.number().int().positive(),
    state: z.enum(["open", "closed"]),
    title: z.string(),
    draft: z.boolean(),
    user: z.object({ type: z.string() }),
    created_at: z.iso.datetime(),
    updated_at: z.iso.datetime(),
    head: z.object({
      ref: z.string().min(1),
      sha: z.string().regex(/^[0-9a-f]{40}$/),
      // null when the fork it came from was deleted.
      repo: z.object({ full_name: fullName }).nullable(),
    }),
    base: z.object({ repo: z.object({ full_name: fullName }) }),
  }),
});

const installationPayload = z.object({
  action: z.string(),
  installation: installationId,
});

const repositoriesPayload = z.object({
  action: z.string(),
  installation: installationId,
  repositories_removed: z.array(z.object({ full_name: fullName })),
});

/**
 * The fields previews need from an event, or null when it is of no use to them: another event or
 * action, a pull request opened by a bot or from a fork, or a payload that does not look like
 * GitHub's.
 */
export function extractGitHubEvent(name: string | null, payload: unknown): GitHubEvent | null {
  switch (name) {
    case "pull_request":
      return pullRequestEvent(payload);
    case "installation": {
      const parsed = installationPayload.safeParse(payload);
      const action = parsed.data?.action;
      if (action !== "deleted" && action !== "suspend" && action !== "unsuspend") return null;
      return { kind: "installation", action, installationId: parsed.data!.installation.id };
    }
    case "installation_repositories": {
      const parsed = repositoriesPayload.safeParse(payload);
      if (!parsed.success || parsed.data.action !== "removed") return null;
      return {
        kind: "repositories_removed",
        installationId: parsed.data.installation.id,
        repoUrls: parsed.data.repositories_removed.map((repo) => repoUrlOf(repo.full_name)),
      };
    }
    default:
      return null;
  }
}

function pullRequestEvent(payload: unknown): PullRequestEvent | null {
  const parsed = pullRequestPayload.safeParse(payload);
  if (!parsed.success || !PULL_REQUEST_ACTIONS.has(parsed.data.action)) return null;
  const pr = parsed.data.pull_request;

  // A bot's pull request, or one from a fork, never gets a preview: nothing about it is kept.
  if (pr.user.type === "Bot") return null;
  if (pr.head.repo?.full_name !== pr.base.repo.full_name) return null;

  return {
    kind: "pull_request",
    installationId: parsed.data.installation.id,
    repoUrl: repoUrlOf(pr.base.repo.full_name),
    number: pr.number,
    title: pr.title.slice(0, MAX_TITLE),
    headBranch: pr.head.ref.slice(0, MAX_BRANCH),
    headSha: pr.head.sha,
    state: pr.state === "closed" ? "closed" : pr.draft ? "draft" : "open",
    openedAt: pr.created_at,
    updatedAt: pr.updated_at,
  };
}
