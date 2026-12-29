import "server-only";

import { z } from "zod";

import { installationModeSchema } from "@/lib/contracts";
import { STORED_INSTALLATION_STATES } from "@/lib/installation-state";
import { installationMode } from "@/lib/installations/mode";
import type { NavInstallation } from "@/lib/installations/nav-installation";
import { createServerSupabase } from "@/lib/supabase/server";

const navRow = z.object({
  id: z.uuid(),
  name: z.string(),
  // An unreadable value shows as "not reported" rather than breaking the navigation.
  mode: installationModeSchema.nullable().catch(null),
  state: z.enum(STORED_INSTALLATION_STATES),
  archived_at: z.string().nullable(),
});

const LOAD_ERROR = "Could not load installations.";

/**
 * The installations of the user's organization, newest first, with only what the navigation needs.
 * Deliberately not `listInstallations`: that one also resolves the newest settings version of each
 * for the list page's applied/saved column, which no menu has a use for.
 *
 * Reads as the logged-in user (anon key plus session), so row level security decides what is
 * visible: there is no organization filter here to forget, and no service role.
 *
 * A failed or unreadable query throws: an empty menu would tell an admin their machines are gone.
 */
export async function listInstallationsForNav(): Promise<NavInstallation[]> {
  const supabase = await createServerSupabase();

  const { data, error } = await supabase
    .from("installations")
    .select("id, name, mode, state, archived_at")
    .order("created_at", { ascending: false });
  if (error) throw new Error(LOAD_ERROR);

  const parsed = z.array(navRow).safeParse(data);
  if (!parsed.success) throw new Error(LOAD_ERROR);
  return parsed.data.map(({ id, name, mode, state, archived_at }) => ({
    id,
    name,
    mode: installationMode(mode, state),
    archived: archived_at !== null,
  }));
}
