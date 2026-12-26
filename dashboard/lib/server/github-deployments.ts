import "server-only";

import { z } from "zod";

import { PREVIEW_REASONS, type PreviewsResponse } from "@/lib/contracts";
import {
  type DeploymentCall,
  type DeploymentRow,
  nextDeploymentCall,
  postedAfter,
} from "@/lib/github-deployments";

import { createAdminClient } from "./admin-client";
import { getWantedPreviews } from "./agent-previews";
import { getAppCredentials } from "./github-app";
import { createInstallationTokens, type InstallationTokens } from "./github-token";

// Previews' GitHub deployments (docs/specs/previews.md §4.6): for each preview, the calls that bring
// GitHub to what the wanted list and the agent's reports say (nextDeploymentCall), each recorded on
// the row once made. A call GitHub refuses (repository removed from the installation, rate limit) is
// left as it is: the preview keeps working, and the periodic sweep makes the call again.

/** A preview row, with what its calls need: the GitHub installation, repository and commit. */
export type DeploymentPreview = DeploymentRow & {
  id: string;
  /** GitHub's own installation id. */
  githubInstallationId: number;
  /** `owner/name`. */
  repo: string;
  prNumber: number;
  headSha: string;
};

/** What syncing needs from the database. The default is the service role; tests pass their own. */
export type DeploymentStore = {
  /** Installations with a preview that may need a call: open, or deployed and not yet inactive. */
  installationsToSync(): Promise<string[]>;
  /** Those previews of an installation, leaving out those of a suspended GitHub installation. */
  previews(installationId: string): Promise<DeploymentPreview[]>;
  wanted(installationId: string): Promise<PreviewsResponse>;
  /**
   * Claims a preview's next call until `until`: only if `github_status_posted` is still `posted` and
   * no other sync holds an unexpired claim. False otherwise: another sync makes the call.
   */
  claim(id: string, posted: string | null, now: Date, until: Date): Promise<boolean>;
  /** Records the call made, and ends the claim. */
  record(id: string, posted: string, deploymentId: number): Promise<void>;
  /** Ends a claim whose call GitHub refused. */
  release(id: string): Promise<void>;
};

/** GitHub's deployments API, for one repository of a GitHub installation. */
export type GitHubDeployments = {
  createDeployment(preview: DeploymentPreview): Promise<number>;
  postStatus(
    preview: DeploymentPreview,
    call: Extract<DeploymentCall, { kind: "status" }>,
  ): Promise<void>;
};

export type DeploymentDeps = {
  store: DeploymentStore;
  github: GitHubDeployments;
  now: () => Date;
};

/** Calls one preview may need in one sync: create, in progress, success or failure. */
const MAX_CALLS_PER_PREVIEW = 3;
/**
 * How long a claim holds: well over one call (10 seconds at most), so a claim outlives its call,
 * and short, so the claim of a sync that stopped half way is taken over by the next sweep.
 */
const CLAIM_MS = 60_000;

/** Brings the GitHub deployments of one installation's previews up to date. Never throws for GitHub. */
export async function syncDeployments(
  installationId: string,
  deps: DeploymentDeps | null = defaultDeps(),
): Promise<void> {
  if (!deps) return;
  const { store } = deps;
  const wanted = new Map(
    (await store.wanted(installationId)).previews.map((entry) => [entry.id, entry]),
  );

  for (const preview of await store.previews(installationId)) {
    try {
      await syncPreview(preview, wanted.get(preview.id) ?? null, deps);
    } catch (error) {
      // Our own words only: GitHub's answer could name the repository; the sweep retries.
      console.error(
        "GitHub deployment failed:",
        error instanceof Error ? error.message : typeof error,
      );
    }
  }
}

/** The periodic sweep's part (§4.5): every installation, so a refused call is made again. */
export async function syncAllDeployments(
  deps: DeploymentDeps | null = defaultDeps(),
): Promise<void> {
  if (!deps) return;
  for (const installationId of await deps.store.installationsToSync()) {
    try {
      await syncDeployments(installationId, deps);
    } catch {
      console.error("GitHub deployments of an installation could not be synced");
    }
  }
}

async function syncPreview(
  preview: DeploymentPreview,
  wanted: { hostname: string } | null,
  { store, github, now }: DeploymentDeps,
): Promise<void> {
  let row = preview;
  for (let i = 0; i < MAX_CALLS_PER_PREVIEW; i++) {
    const call = nextDeploymentCall(row, wanted);
    if (!call) return;
    // Claimed before the call, so two syncs at once (the sweep, a status report) never both make
    // it: a second deployment would be left on GitHub, never recorded nor made inactive.
    const at = now();
    if (!(await store.claim(row.id, row.posted, at, new Date(at.getTime() + CLAIM_MS)))) return;
    let deploymentId: number;
    try {
      deploymentId =
        call.kind === "create"
          ? await github.createDeployment(row)
          : (await github.postStatus(row, call), call.deploymentId);
    } catch (error) {
      await store.release(row.id).catch(() => {});
      throw error;
    }
    const posted = postedAfter(call);
    await store.record(row.id, posted, deploymentId);
    row = { ...row, posted, deploymentId };
  }
}

// ---------------------------------------------------------------- GitHub

const GITHUB_API = "https://api.github.com";
const GITHUB_TIMEOUT_MS = 10_000;
const deploymentAnswer = z.object({ id: z.number().int() });

/** The deployments API with a token from `tokens` for each call. */
export function createGitHubDeployments(
  tokens: InstallationTokens,
  fetcher: typeof fetch,
): GitHubDeployments {
  async function post(preview: DeploymentPreview, path: string, body: object) {
    const token = await tokens.tokenFor(preview.githubInstallationId, preview.repo);
    const response = await fetcher(`${GITHUB_API}/repos/${preview.repo}${path}`, {
      method: "POST",
      headers: {
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`GitHub refused a deployment call (${response.status}).`);
    return response.json().catch(() => null);
  }

  return {
    async createDeployment(preview) {
      const answer = deploymentAnswer.safeParse(
        await post(preview, "/deployments", {
          ref: preview.headSha,
          environment: `preview/pr-${preview.prNumber}`,
          transient_environment: true,
          production_environment: false,
          auto_merge: false,
          required_contexts: [],
          description: "Podded preview",
        }),
      );
      if (!answer.success) throw new Error("GitHub created no deployment.");
      return answer.data.id;
    },

    async postStatus(preview, call) {
      await post(preview, `/deployments/${call.deploymentId}/statuses`, {
        state: call.state,
        ...(call.environmentUrl && { environment_url: call.environmentUrl }),
        ...(call.logUrl && { log_url: call.logUrl }),
        description: call.description,
      });
    },
  };
}

// ---------------------------------------------------------------- defaults

/** One cache per server process: tokens live in its memory only. */
let tokens: InstallationTokens | null = null;

/** The service role and the Podded App, or null when the App's key is not configured. */
function defaultDeps(): DeploymentDeps | null {
  const credentials = getAppCredentials();
  if (!credentials) return null;
  tokens ??= createInstallationTokens(credentials, {
    fetch: (...args) => globalThis.fetch(...args),
    now: () => new Date(),
  });
  return {
    store: adminStore(),
    github: createGitHubDeployments(tokens, globalThis.fetch),
    now: () => new Date(),
  };
}

const DB_ERROR = "Could not read or record the previews' deployments.";
/** Rows read per page: below PostgREST's usual max-rows (1000). */
const PAGE = 500;
/** Open, or deployed and not yet inactive. A closed row never deployed is null here and left out. */
const MAY_NEED_A_CALL = 'pr_state.eq.open,github_status_posted.not.like."*:inactive"';

const previewRow = z.object({
  id: z.string(),
  repo_url: z.string().regex(/^https:\/\/github\.com\/[^/]+\/[^/]+\.git$/),
  pr_number: z.number().int(),
  head_sha: z.string(),
  generation: z.number().int(),
  github_deployment_id: z.number().int().nullable(),
  github_status_posted: z.string().nullable(),
  agent_state: z.enum(["starting", "running", "failed"]).nullable(),
  agent_generation: z.number().int().nullable(),
  agent_reason: z.enum(PREVIEW_REASONS).nullable(),
  agent_step: z.number().int().nullable(),
  github_installations: z
    .object({ installation_id: z.number().int(), suspended_at: z.string().nullable() })
    .nullable(),
});

function adminStore(): DeploymentStore {
  const admin = createAdminClient();
  return {
    async installationsToSync() {
      // Paged: one answer holds at most PostgREST's max-rows, and a cut list would skip installations.
      const ids = new Set<string>();
      for (let from = 0; ; from += PAGE) {
        const { data, error } = await admin
          .from("previews")
          .select("installation_id")
          .or(MAY_NEED_A_CALL)
          .order("id")
          .range(from, from + PAGE - 1);
        if (error) throw new Error(DB_ERROR);
        for (const row of data ?? []) ids.add((row as { installation_id: string }).installation_id);
        if ((data ?? []).length < PAGE) return [...ids];
      }
    },

    async previews(installationId) {
      const { data, error } = await admin
        .from("previews")
        .select(
          "id, repo_url, pr_number, head_sha, generation, github_deployment_id, github_status_posted, agent_state, agent_generation, agent_reason, agent_step, github_installations(installation_id, suspended_at)",
        )
        .eq("installation_id", installationId)
        .or(MAY_NEED_A_CALL);
      if (error) throw new Error(DB_ERROR);

      return (data ?? []).flatMap((raw): DeploymentPreview[] => {
        const row = previewRow.safeParse(raw);
        const github = row.data?.github_installations;
        // A suspended installation gets no token; one that is gone took its previews with it.
        if (!row.success || !github || github.suspended_at !== null) return [];
        const r = row.data;
        return [
          {
            id: r.id,
            githubInstallationId: github.installation_id,
            repo: r.repo_url.replace(/^https:\/\/github\.com\//, "").replace(/\.git$/, ""),
            prNumber: r.pr_number,
            headSha: r.head_sha,
            generation: r.generation,
            deploymentId: r.github_deployment_id,
            posted: r.github_status_posted,
            agentState: r.agent_state,
            agentGeneration: r.agent_generation,
            agentReason: r.agent_reason,
            agentStep: r.agent_step,
          },
        ];
      });
    },

    wanted: (installationId) => getWantedPreviews(installationId),

    async claim(id, posted, now, until) {
      const claim = admin
        .from("previews")
        .update({ github_claimed_until: until.toISOString() })
        .eq("id", id)
        .or(`github_claimed_until.is.null,github_claimed_until.lt."${now.toISOString()}"`);
      const { data, error } = await (
        posted === null
          ? claim.is("github_status_posted", null)
          : claim.eq("github_status_posted", posted)
      ).select("id");
      if (error) throw new Error(DB_ERROR);
      return (data ?? []).length > 0;
    },

    async record(id, posted, deploymentId) {
      const { error } = await admin
        .from("previews")
        .update({
          github_status_posted: posted,
          github_deployment_id: deploymentId,
          github_claimed_until: null,
        })
        .eq("id", id);
      if (error) throw new Error(DB_ERROR);
    },

    async release(id) {
      const { error } = await admin
        .from("previews")
        .update({ github_claimed_until: null })
        .eq("id", id);
      if (error) throw new Error(DB_ERROR);
    },
  };
}
