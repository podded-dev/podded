import "server-only";

import { z } from "zod";

import { type InstallationMode, installationModeSchema } from "@/lib/contracts";
import { STORED_INSTALLATION_STATES } from "@/lib/installation-state";
import { installationMode } from "@/lib/installations/mode";
import { getAuthorEmails } from "@/lib/server/author-emails";
import { createServerSupabase } from "@/lib/supabase/server";

import type { StoredVersion } from "./summarize-versions";

const installationRow = z.object({
  id: z.uuid(),
  name: z.string(),
  org_id: z.uuid(),
  // As the agent reported it. Only picks the tabs, so unreadable is unknown.
  mode: installationModeSchema.nullable().catch(null),
  state: z.enum(STORED_INSTALLATION_STATES),
});
const versionRow = z.object({
  version: z.number().int().min(1),
  // Validated later against the contract: an old version may predate a change of it.
  settings: z.unknown(),
  created_at: z.string(),
  created_by: z.uuid().nullable(),
});

const LOAD_ERROR = "Could not load the history.";

/**
 * An installation with every settings version saved for it, oldest first, each with the email of
 * the person who saved it. Reads as the logged-in user (anon key plus session), so row level
 * security decides what is visible: an installation of another organization comes back as null,
 * the same as one that does not exist. Only the emails need more than that (getAuthorEmails).
 *
 * A failed or unreadable query throws: an empty history would look like nothing was ever saved.
 */
export async function loadHistory(installationId: string): Promise<{
  installation: { id: string; name: string; mode: InstallationMode | null };
  versions: StoredVersion[];
} | null> {
  if (!z.uuid().safeParse(installationId).success) return null;
  const supabase = await createServerSupabase();

  const lookup = await supabase
    .from("installations")
    .select("id, name, org_id, mode, state")
    .eq("id", installationId)
    .maybeSingle();
  if (lookup.error) throw new Error(LOAD_ERROR);
  if (!lookup.data) return null;
  const installation = installationRow.safeParse(lookup.data);
  if (!installation.success) throw new Error(LOAD_ERROR);

  const stored = await supabase
    .from("settings_versions")
    .select("version, settings, created_at, created_by")
    .eq("installation_id", installationId)
    .order("version", { ascending: true });
  if (stored.error) throw new Error(LOAD_ERROR);
  const rows = z.array(versionRow).safeParse(stored.data);
  if (!rows.success) throw new Error(LOAD_ERROR);

  const authors = await getAuthorEmails(
    installation.data.org_id,
    rows.data.flatMap((row) => (row.created_by === null ? [] : [row.created_by])),
  );

  return {
    installation: {
      id: installation.data.id,
      name: installation.data.name,
      mode: installationMode(installation.data.mode, installation.data.state),
    },
    versions: rows.data.map((row) => ({
      version: row.version,
      settings: row.settings,
      createdAt: row.created_at,
      author: row.created_by === null ? null : (authors.get(row.created_by) ?? null),
    })),
  };
}
