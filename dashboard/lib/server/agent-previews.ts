import "server-only";

import { z } from "zod";

import {
  type Previews,
  type PreviewsResponse,
  previewsResponseSchema,
  type SettingsResponse,
} from "@/lib/contracts";
import { type PreviewRow, wantedPreviews } from "@/lib/previews";

import { createAdminClient } from "./admin-client";
import { getLatestSettings } from "./agent-settings";

const READ_ERROR = "Could not read the previews.";

/** The `previews` of settings: only workspace settings may have them. */
export function previewsOf(
  settings: SettingsResponse["settings"] | undefined,
): Previews | undefined {
  return settings && "previews" in settings ? settings.previews : undefined;
}

const previewRow = z.object({
  id: z.string(),
  repo_url: z.string(),
  pr_number: z.number().int(),
  head_sha: z.string(),
  generation: z.number().int(),
  hostname: z.string(),
  pr_state: z.enum(["open", "draft", "closed"]),
  stopped_by_user: z.boolean(),
  last_push_at: z.string(),
  github_installations: z.object({ suspended_at: z.string().nullable() }).nullable(),
});

/**
 * The previews an installation should run now (Contract 2, GET /api/agent/previews): its open pull
 * requests, by the rules of wantedPreviews, under the `previews` of its newest settings.
 *
 * The agent has no user session, so this reads with the service role: the installation id must be
 * the one from a verified agent key, never one the request names. What is sent is checked against
 * the contract first; a row that breaks it throws (our data is wrong, and an answer the agent would
 * refuse helps nobody).
 */
export async function getWantedPreviews(
  installationId: string,
  now: Date = new Date(),
): Promise<PreviewsResponse> {
  const previews = previewsOf((await getLatestSettings(installationId))?.settings);
  if (!previews) return { previews: [] };

  const { data, error } = await createAdminClient()
    .from("previews")
    .select(
      "id, repo_url, pr_number, head_sha, generation, hostname, pr_state, stopped_by_user, last_push_at, github_installations(suspended_at)",
    )
    .eq("installation_id", installationId)
    .eq("pr_state", "open");
  if (error) throw new Error(READ_ERROR);

  const rows: PreviewRow[] = (data ?? []).map((raw) => {
    const row = previewRow.safeParse(raw);
    if (!row.success) throw new Error(READ_ERROR);
    const { github_installations: github, ...rest } = row.data;
    // A preview whose GitHub installation is gone or suspended gets no events: it is not wanted.
    return { ...rest, suspended: github === null || github.suspended_at !== null };
  });

  const answer = previewsResponseSchema.safeParse(wantedPreviews(rows, previews, now));
  if (!answer.success) throw new Error(READ_ERROR);
  return answer.data;
}
