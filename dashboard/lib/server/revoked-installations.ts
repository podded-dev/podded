import "server-only";

import { z } from "zod";

import { createAdminClient } from "./admin-client";

const credentialRow = z.object({
  installation_id: z.uuid(),
  revoked_at: z.string().nullable(),
});

const LOAD_ERROR = "Could not load the installations.";

/**
 * Which of `installationIds` had their access revoked: an agent key was made for them and none works
 * any more. Agent keys are readable by the service role only, so this takes ids the caller got from
 * rows its user may see, and gives back nothing but which of them are revoked. A failed query throws.
 */
export async function revokedInstallations(
  installationIds: readonly string[],
): Promise<Set<string>> {
  if (installationIds.length === 0) return new Set();
  const { data, error } = await createAdminClient()
    .from("agent_credentials")
    .select("installation_id, revoked_at")
    .in("installation_id", [...installationIds]);
  if (error) throw new Error(LOAD_ERROR);
  const rows = z.array(credentialRow).safeParse(data);
  if (!rows.success) throw new Error(LOAD_ERROR);

  const revoked = new Set(rows.data.map((row) => row.installation_id));
  for (const row of rows.data) if (row.revoked_at === null) revoked.delete(row.installation_id);
  return revoked;
}
