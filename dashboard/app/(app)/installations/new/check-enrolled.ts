import { createBrowserSupabase } from "@/lib/supabase/client";

/**
 * Has the agent of this installation enrolled yet? Reads as the logged-in user (row level security
 * lets members of the organization read their installations, and nobody else's). Enrolling moves
 * the installation out of "pending", whatever state it is in afterwards.
 *
 * Throws when the read fails, so the caller can tell "not yet" from "could not check".
 */
export async function checkEnrolled(installationId: string): Promise<boolean> {
  const { data, error } = await createBrowserSupabase()
    .from("installations")
    .select("state")
    .eq("id", installationId)
    .maybeSingle();
  if (error) throw new Error("Could not check the installation.");
  return data !== null && data.state !== "pending";
}
