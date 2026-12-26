import "server-only";

import { z } from "zod";

import { PREVIEW_REASONS, previewStateSchema, REPO_ACCESS_STATES } from "@/lib/contracts";
import type { PreviewListRow } from "@/lib/preview-list";
import type { RepoAccess } from "@/lib/settings/preview-repos";
import { createServerSupabase } from "@/lib/supabase/server";

// What the Previews page reads besides the settings: the repositories' deploy key access the agent
// reported, the organization's GitHub connection, and the installation's previews. Read as the
// logged-in user, so row level security decides what is visible. A failed or unreadable query throws.

const LOAD_ERROR = "Could not load the previews.";

const reportedRepos = z.array(
  z.object({ url: z.string(), access: z.enum(REPO_ACCESS_STATES).optional() }),
);

const githubRow = z.object({
  installation_id: z.number(),
  account_login: z.string(),
  suspended_at: z.string().nullable(),
});

const previewRow = z.object({
  id: z.string(),
  repo_url: z.string(),
  pr_number: z.number().int(),
  pr_title: z.string(),
  head_branch: z.string(),
  head_sha: z.string(),
  generation: z.number().int(),
  hostname: z.string(),
  pr_state: z.enum(["open", "draft", "closed"]),
  stopped_by_user: z.boolean(),
  opened_at: z.string(),
  last_push_at: z.string(),
  agent_state: previewStateSchema.nullable(),
  agent_reason: z.enum(PREVIEW_REASONS).nullable(),
  agent_step: z.number().int().nullable(),
  agent_generation: z.number().int().nullable(),
  github_installations: z.object({ suspended_at: z.string().nullable() }).nullable(),
});

/** Most rows the list shows: every open pull request, and the newest of those gone. */
const MAX_ROWS = 200;

export type GitHubAccount = { installationId: number; login: string; suspended: boolean };

export type PreviewsPageData = {
  /** Deploy key access per repository URL, as the agent last reported it. */
  access: Record<string, RepoAccess>;
  github: GitHubAccount[];
  rows: PreviewListRow[];
};

export async function loadPreviewsPage(installationId: string): Promise<PreviewsPageData> {
  const supabase = await createServerSupabase();
  const [installation, github, previews] = await Promise.all([
    supabase.from("installations").select("repos").eq("id", installationId).maybeSingle(),
    supabase
      .from("github_installations")
      .select("installation_id, account_login, suspended_at")
      .order("created_at", { ascending: true }),
    supabase
      .from("previews")
      .select(
        "id, repo_url, pr_number, pr_title, head_branch, head_sha, generation, hostname, pr_state, stopped_by_user, opened_at, last_push_at, agent_state, agent_reason, agent_step, agent_generation, github_installations(suspended_at)",
      )
      .eq("installation_id", installationId)
      .order("last_push_at", { ascending: false })
      .limit(MAX_ROWS),
  ]);
  if (installation.error || github.error || previews.error) throw new Error(LOAD_ERROR);

  // Unreadable or not yet reported: no access known, so nothing can be picked rather than an error.
  const repos = reportedRepos.catch([]).parse(installation.data?.repos ?? []);
  const access: Record<string, RepoAccess> = {};
  for (const repo of repos) if (repo.access) access[repo.url] = repo.access;

  const accounts = z.array(githubRow).safeParse(github.data);
  const rows = z.array(previewRow).safeParse(previews.data);
  if (!accounts.success || !rows.success) throw new Error(LOAD_ERROR);

  return {
    access,
    github: accounts.data.map((row) => ({
      installationId: row.installation_id,
      login: row.account_login,
      suspended: row.suspended_at !== null,
    })),
    rows: rows.data.map(({ github_installations: connection, ...row }) => ({
      ...row,
      // Gone or suspended on GitHub: no events come, so it is not wanted (as for the agent).
      suspended: connection === null || connection.suspended_at !== null,
    })),
  };
}
