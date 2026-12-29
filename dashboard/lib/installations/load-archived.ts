import "server-only";

import { z } from "zod";

import { createServerSupabase } from "@/lib/supabase/server";

const row = z.object({ archived_at: z.string().nullable() });

/**
 * When an installation was archived, or null when it is not. Reads as the logged-in user, so an
 * installation they cannot see is null too: the page itself answers that one with "not found". A
 * failed query throws: an archived installation must not open as one that can be changed.
 */
export async function loadArchivedAt(installationId: string): Promise<string | null> {
  if (!z.uuid().safeParse(installationId).success) return null;
  const supabase = await createServerSupabase();
  const { data, error } = await supabase
    .from("installations")
    .select("archived_at")
    .eq("id", installationId)
    .maybeSingle();
  if (error) throw new Error("Could not load the installation.");
  if (!data) return null;
  const parsed = row.safeParse(data);
  if (!parsed.success) throw new Error("Could not load the installation.");
  return parsed.data.archived_at;
}
