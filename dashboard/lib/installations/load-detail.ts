import "server-only";

import { z } from "zod";

import { storedChatAddress } from "@/lib/chat-address";
import { installationModeSchema, statusStateSchema } from "@/lib/contracts";
import { STORED_INSTALLATION_STATES } from "@/lib/installation-state";
import type { InstallationDetail } from "@/lib/installations/detail";
import { installationMode } from "@/lib/installations/mode";
import { storedPods } from "@/lib/installations/pods";
import { parseSelfcheck } from "@/lib/installations/summarize-selfcheck";
import { createServerSupabase } from "@/lib/supabase/server";

export const TIMELINE_LENGTH = 20;

const installationRow = z.object({
  id: z.uuid(),
  name: z.string(),
  state: z.enum(STORED_INSTALLATION_STATES),
  applied_version: z.number().int().nullable(),
  agent_version: z.string().nullable(),
  chart_version: z.string().nullable(),
  last_seen_at: z.string().nullable(),
  chat_url: z.unknown().transform(storedChatAddress),
  // An unreadable value shows as "not reported" rather than breaking the page.
  mode: installationModeSchema.nullable().catch(null),
  pods: z.unknown().transform(storedPods),
  // The release the machine runs and the one chosen for it (ADR 9). A value that does not match
  // shows as "not reported" rather than breaking the page.
  release_version: z.string().nullable().catch(null),
  target_release_version: z.string().nullable().catch(null),
  target_release_at: z.string().nullable().catch(null),
  revoked_at: z.string().nullable(),
  archived_at: z.string().nullable(),
});
const reportRow = z.object({
  id: z.number(),
  reported_at: z.string(),
  applied_version: z.number().int().nullable(),
  state: statusStateSchema,
  error: z.object({ code: z.string(), message: z.string().optional() }).nullable(),
  selfcheck: z.unknown(),
});
const versionRow = z.object({ version: z.number().int() });

const LOAD_ERROR = "Could not load the installation.";

/**
 * An installation with its newest settings version and its last TIMELINE_LENGTH status reports
 * (newest first). Reads as the logged-in user, so row level security decides what is visible: an
 * installation of another organization comes back as null, the same as one that does not exist.
 * A failed or unreadable query throws rather than showing a half-empty page.
 */
export async function loadInstallationDetail(
  installationId: string,
): Promise<InstallationDetail | null> {
  if (!z.uuid().safeParse(installationId).success) return null;
  const supabase = await createServerSupabase();

  const lookup = await supabase
    .from("installations")
    .select(
      "id, name, state, applied_version, agent_version, chart_version, last_seen_at, chat_url, mode, pods, " +
        "release_version, target_release_version, target_release_at, revoked_at, archived_at",
    )
    .eq("id", installationId)
    .maybeSingle();
  if (lookup.error) throw new Error(LOAD_ERROR);
  if (!lookup.data) return null;
  const installation = installationRow.safeParse(lookup.data);
  if (!installation.success) throw new Error(LOAD_ERROR);

  const [latest, reports] = await Promise.all([
    supabase
      .from("settings_versions")
      .select("version")
      .eq("installation_id", installationId)
      .order("version", { ascending: false })
      .limit(1)
      .maybeSingle(),
    supabase
      .from("status_reports")
      .select("id, reported_at, applied_version, state, error, selfcheck")
      .eq("installation_id", installationId)
      .order("reported_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(TIMELINE_LENGTH),
  ]);
  if (latest.error || reports.error) throw new Error(LOAD_ERROR);
  const version = latest.data ? versionRow.safeParse(latest.data) : null;
  if (version && !version.success) throw new Error(LOAD_ERROR);
  const rows = z.array(reportRow).safeParse(reports.data);
  if (!rows.success) throw new Error(LOAD_ERROR);

  const timeline = rows.data.map((row) => ({
    id: row.id,
    reportedAt: row.reported_at,
    appliedVersion: row.applied_version,
    state: row.state,
    error: row.error,
  }));

  return {
    installation: {
      ...installation.data,
      mode: installationMode(installation.data.mode, installation.data.state),
    },
    desiredVersion: version?.success ? version.data.version : null,
    timeline,
    // The newest report may predate self-checks or no longer match the contract: show nothing then.
    selfcheck: rows.data[0] ? parseSelfcheck(rows.data[0].selfcheck) : null,
  };
}
