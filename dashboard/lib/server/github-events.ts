import "server-only";

import { randomBytes } from "node:crypto";

import { z } from "zod";

import type { Previews } from "@/lib/contracts";
import { newPreviewId, previewHostname } from "@/lib/previews";

import { createAdminClient } from "./admin-client";
import { previewsOf } from "./agent-previews";
import { getLatestSettings } from "./agent-settings";
import type { GitHubEvent, PullRequestEvent } from "./github-webhook";

// Turning GitHub's events into previews (docs/specs/previews.md §4.4, §5.4). Every event is read as
// the state of the pull request at its `updated_at`, not as a step: processing one twice does no
// harm, a push is a new head commit whatever the action that told us, and an event older than the
// newest one applied (GitHub does not keep delivery order; the sweep retries late) changes nothing.

/** A pull request to preview, for upsert_preview. `id` and `hostname` are used only for a new row. */
export type UpsertPreview = {
  id: string;
  installationId: string;
  githubInstallationId: string;
  repoUrl: string;
  number: number;
  title: string;
  headBranch: string;
  headSha: string;
  hostname: string;
  openedAt: string;
  pushedAt: string;
  /** The pull request's updated_at in the event: an older event than the one applied is ignored. */
  updatedAt: string;
};

/** What processing needs from the database. The default is the service role; tests pass their own. */
export type PreviewEventStore = {
  /** The connected GitHub installation (its row id and organization), or null. */
  findGitHubInstallation(installationId: number): Promise<{ id: string; orgId: string } | null>;
  /** Each installation of the organization that is not archived, with the `previews` of its newest settings. */
  previewSettings(
    orgId: string,
  ): Promise<{ installationId: string; previews: Previews | undefined }[]>;
  /** "hostname_taken" when another pull request of the installation already has the hostname. */
  upsertPreview(preview: UpsertPreview): Promise<"ok" | "hostname_taken">;
  /** A pull request that became a draft or closed at `at`, wherever it is previewed, unless a newer event was applied. */
  setPullRequestState(
    githubInstallationId: string,
    repoUrl: string,
    number: number,
    state: "draft" | "closed",
    title: string,
    at: string,
  ): Promise<void>;
  /** Repositories the GitHub installation no longer sees: their pull requests are closed for us. */
  closeRepositories(githubInstallationId: string, repoUrls: string[], at: string): Promise<void>;
  deleteGitHubInstallation(installationId: number): Promise<void>;
  setSuspended(installationId: number, at: string | null): Promise<void>;
};

export type GitHubEventDeps = {
  store: PreviewEventStore;
  now: () => Date;
  newId: () => string;
  /** 2 hex, to tell apart two hostnames that would be the same. */
  suffix: () => string;
};

function defaultDeps(): GitHubEventDeps {
  return {
    store: adminStore(),
    now: () => new Date(),
    newId: newPreviewId,
    suffix: () => randomBytes(1).toString("hex"),
  };
}

/** Hostnames tried for a new preview: the plain one, then a few with a suffix. */
const HOSTNAME_ATTEMPTS = 4;

/** Applies one event. Throws when the database fails, so the sweep tries it again. */
export async function applyGitHubEvent(
  event: GitHubEvent,
  deps: GitHubEventDeps = defaultDeps(),
): Promise<void> {
  const { store } = deps;
  const now = deps.now().toISOString();
  switch (event.kind) {
    case "installation":
      if (event.action === "deleted") return store.deleteGitHubInstallation(event.installationId);
      return store.setSuspended(event.installationId, event.action === "suspend" ? now : null);
    case "repositories_removed": {
      const github = await store.findGitHubInstallation(event.installationId);
      if (github) await store.closeRepositories(github.id, event.repoUrls, now);
      return;
    }
    case "pull_request":
      return applyPullRequest(event, deps);
  }
}

async function applyPullRequest(event: PullRequestEvent, deps: GitHubEventDeps): Promise<void> {
  const { store } = deps;
  const github = await store.findGitHubInstallation(event.installationId);
  if (!github) return;

  if (event.state !== "open") {
    return store.setPullRequestState(
      github.id,
      event.repoUrl,
      event.number,
      event.state,
      event.title,
      event.updatedAt,
    );
  }

  // The repository must be in the previews of exactly one installation of the organization. GitHub
  // names it in its own case; Contract 1 lets a URL be written in any, so they compare in lowercase.
  const targets = (await store.previewSettings(github.orgId)).flatMap(
    ({ installationId, previews }) =>
      previews?.repos.some((repo) => repo.url.toLowerCase() === event.repoUrl)
        ? [{ installationId, domain: previews.domain }]
        : [],
  );
  if (targets.length !== 1) return;
  const { installationId, domain } = targets[0];

  for (let attempt = 0; attempt < HOSTNAME_ATTEMPTS; attempt++) {
    const suffix = attempt === 0 ? undefined : deps.suffix();
    const outcome = await store.upsertPreview({
      id: deps.newId(),
      installationId,
      githubInstallationId: github.id,
      repoUrl: event.repoUrl,
      number: event.number,
      title: event.title,
      headBranch: event.headBranch,
      headSha: event.headSha,
      hostname: previewHostname(event.number, event.repoUrl, domain, suffix),
      openedAt: event.openedAt,
      pushedAt: event.updatedAt,
      updatedAt: event.updatedAt,
    });
    if (outcome === "ok") return;
  }
  throw new Error("Could not find a free hostname for the preview.");
}

// ---------------------------------------------------------------- the database

const UNIQUE_VIOLATION = "23505";
const DB_ERROR = "Could not process the GitHub event.";

const githubRow = z.object({ id: z.uuid(), org_id: z.uuid() });

function adminStore(): PreviewEventStore {
  const admin = createAdminClient();
  const check = ({ error }: { error: unknown }) => {
    if (error) throw new Error(DB_ERROR);
  };
  return {
    async findGitHubInstallation(installationId) {
      const { data, error } = await admin
        .from("github_installations")
        .select("id, org_id")
        .eq("installation_id", installationId)
        .maybeSingle();
      if (error) throw new Error(DB_ERROR);
      const row = githubRow.safeParse(data);
      return row.success ? { id: row.data.id, orgId: row.data.org_id } : null;
    },

    async previewSettings(orgId) {
      const { data: installations, error } = await admin
        .from("installations")
        .select("id")
        .eq("org_id", orgId)
        // Read-only, so no new preview; and its repositories are free for the machine replacing it.
        .is("archived_at", null);
      if (error) throw new Error(DB_ERROR);
      const ids = (installations ?? []).map((row: { id: string }) => row.id);
      if (ids.length === 0) return [];

      return Promise.all(
        ids.map(async (installationId) => {
          const settings = (await getLatestSettings(installationId))?.settings;
          return { installationId, previews: previewsOf(settings) };
        }),
      );
    },

    async upsertPreview(preview) {
      const { error } = await admin.rpc("upsert_preview", {
        p_id: preview.id,
        p_installation_id: preview.installationId,
        p_github_installation_id: preview.githubInstallationId,
        p_repo_url: preview.repoUrl,
        p_pr_number: preview.number,
        p_pr_title: preview.title,
        p_head_branch: preview.headBranch,
        p_head_sha: preview.headSha,
        p_hostname: preview.hostname,
        p_opened_at: preview.openedAt,
        p_pushed_at: preview.pushedAt,
        p_updated_at: preview.updatedAt,
      });
      if (error?.code === UNIQUE_VIOLATION) return "hostname_taken";
      if (error) throw new Error(DB_ERROR);
      return "ok";
    },

    async setPullRequestState(githubInstallationId, repoUrl, number, state, title, at) {
      check(
        await admin
          .from("previews")
          .update({
            pr_state: state,
            pr_title: title,
            closed_at: state === "closed" ? at : null,
            pr_updated_at: at,
          })
          .eq("github_installation_id", githubInstallationId)
          .eq("repo_url", repoUrl)
          .eq("pr_number", number)
          .lte("pr_updated_at", at),
      );
    },

    async closeRepositories(githubInstallationId, repoUrls, at) {
      check(
        await admin
          .from("previews")
          .update({ pr_state: "closed", closed_at: at })
          .eq("github_installation_id", githubInstallationId)
          .in("repo_url", repoUrls)
          .neq("pr_state", "closed"),
      );
    },

    async deleteGitHubInstallation(installationId) {
      // Its previews go with it (on delete cascade).
      check(
        await admin.from("github_installations").delete().eq("installation_id", installationId),
      );
    },

    async setSuspended(installationId, at) {
      check(
        await admin
          .from("github_installations")
          .update({ suspended_at: at })
          .eq("installation_id", installationId),
      );
    },
  };
}
