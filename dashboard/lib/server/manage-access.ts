import "server-only";

import { z } from "zod";

import type { createAdminClient } from "./admin-client";

// Who may change an installation. Read with the SERVICE ROLE, which bypasses row level security,
// so this is a check in code, not a policy: it is what guards every installation write, and the
// user id must be one the caller verified with Supabase, never one a request named.
// (lib/server/membership.ts is the other thing: the logged-in user's own organization, read as
// them, for pages.)

/** Roles that may manage an organization's installations. Any other role (a future read-only one) may not. */
const managerRow = z.object({ role: z.enum(["owner", "admin"]) });

type Admin = ReturnType<typeof createAdminClient>;

/**
 * Whether a user may manage the installations of an organization.
 *
 * Throws when the membership cannot be read: a failed lookup is an error, never a yes. Callers
 * refuse with their own error type, and refuse an installation that does not exist the same way,
 * so ids cannot be probed.
 */
export async function canManageOrg(admin: Admin, userId: string, orgId: string): Promise<boolean> {
  const { data, error } = await admin
    .from("memberships")
    .select("role")
    .eq("org_id", orgId)
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw new Error("Could not check your permissions.");
  return managerRow.safeParse(data).success;
}
