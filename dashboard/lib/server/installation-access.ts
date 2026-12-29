import "server-only";

import { z } from "zod";

import { installationModeSchema } from "@/lib/contracts";

import type { createAdminClient } from "./admin-client";
import { canManageOrg } from "./manage-access";

// The installation a user asks to change, read with the service role, once they are known to manage
// its organization (canManageOrg). One answer for an installation that does not exist and one of
// another organization, so ids cannot be probed from the browser.

const installationRow = z.object({
  org_id: z.uuid(),
  name: z.string(),
  mode: installationModeSchema.nullable().optional(),
  archived_at: z.string().nullable().optional(),
});

export type ManagedInstallation = {
  orgId: string;
  name: string;
  /** Null until the agent reports it (then: chat). */
  mode: z.infer<typeof installationModeSchema> | null;
  /** Archived: read-only, so the caller refuses any write. */
  archived: boolean;
};

/**
 * The installation, when `userId` (verified with Supabase by the caller) is an owner or admin of its
 * organization; null when it does not exist or they are not. Throws when it cannot be read: a failed
 * lookup is an error, never a yes.
 */
export async function managedInstallation(
  admin: ReturnType<typeof createAdminClient>,
  userId: string,
  installationId: string,
): Promise<ManagedInstallation | null> {
  const lookup = await admin
    .from("installations")
    .select("org_id, name, mode, archived_at")
    .eq("id", installationId)
    .maybeSingle();
  if (lookup.error) throw new Error("Could not read the installation.");
  const installation = installationRow.safeParse(lookup.data);
  if (!installation.success) return null;
  const { org_id: orgId, name, mode, archived_at } = installation.data;
  if (!(await canManageOrg(admin, userId, orgId))) return null;
  return { orgId, name, mode: mode ?? null, archived: Boolean(archived_at) };
}
