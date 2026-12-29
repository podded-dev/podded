import "server-only";

import { z } from "zod";

import { STORED_INSTALLATION_STATES } from "@/lib/installation-state";
import type { InstallationRow } from "@/lib/installations/row";
import { createServerSupabase } from "@/lib/supabase/server";

const installationRow = z.object({
  id: z.uuid(),
  name: z.string(),
  state: z.enum(STORED_INSTALLATION_STATES),
  last_seen_at: z.string().nullable(),
  applied_version: z.number().int().nullable(),
  agent_version: z.string().nullable(),
  archived_at: z.string().nullable(),
});

const versionRow = z.object({ installation_id: z.uuid(), version: z.number().int() });

const LOAD_ERROR = "Could not load installations.";

/**
 * The installations of the user's organization, newest first, each with the newest settings
 * version saved for it. Reads as the logged-in user (anon key plus session), so row level security
 * decides what is visible: there is no organization filter here to forget, and no service role.
 *
 * Archived ones are included, with when: the page decides whether to show them, and says how many there
 * are. Anything else that lists or counts installations must leave them out.
 *
 * A failed or unreadable query throws: an empty list would tell an admin their machines are gone.
 */
export async function listInstallations(): Promise<InstallationRow[]> {
  const supabase = await createServerSupabase();

  const installations = await supabase
    .from("installations")
    .select("id, name, state, last_seen_at, applied_version, agent_version, archived_at")
    .order("created_at", { ascending: false });
  if (installations.error) throw new Error(LOAD_ERROR);

  const parsed = z.array(installationRow).safeParse(installations.data);
  if (!parsed.success) throw new Error(LOAD_ERROR);
  if (parsed.data.length === 0) return [];

  // One row per saved version, so take the highest per installation here. Versions are small
  // integers and an installation has few of them, so this stays cheap.
  const versions = await supabase
    .from("settings_versions")
    .select("installation_id, version")
    .in(
      "installation_id",
      parsed.data.map((row) => row.id),
    );
  if (versions.error) throw new Error(LOAD_ERROR);

  const parsedVersions = z.array(versionRow).safeParse(versions.data);
  if (!parsedVersions.success) throw new Error(LOAD_ERROR);

  const newestVersionByInstallation = new Map<string, number>();
  for (const { installation_id, version } of parsedVersions.data) {
    if (version > (newestVersionByInstallation.get(installation_id) ?? 0))
      newestVersionByInstallation.set(installation_id, version);
  }

  return parsed.data.map((row) => ({
    ...row,
    desired_version: newestVersionByInstallation.get(row.id) ?? null,
  }));
}
