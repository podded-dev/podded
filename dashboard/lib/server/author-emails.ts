import "server-only";

import { z } from "zod";

import { createAdminClient } from "./admin-client";

const memberRow = z.object({ user_id: z.uuid() });

const LOAD_ERROR = "Could not load the authors.";

/**
 * The email of each person in `userIds`, for showing who saved a settings version. Emails live in
 * Supabase Auth, which only the service role can read, so this is the one place that does it.
 *
 * Only members of `orgId` are looked up: the caller got the ids from rows its user may see, but an
 * email must never leave for someone who is not part of that organization (a former member's
 * address, say). Others are left out of the result, and so is anyone whose account cannot be read:
 * the page then shows "Unknown". A failed membership check throws, because guessing could leak.
 */
export async function getAuthorEmails(
  orgId: string,
  userIds: readonly string[],
): Promise<Map<string, string>> {
  const ids = [...new Set(userIds)].filter((id) => z.uuid().safeParse(id).success);
  if (ids.length === 0) return new Map();

  const admin = createAdminClient();
  const members = await admin
    .from("memberships")
    .select("user_id")
    .eq("org_id", orgId)
    .in("user_id", ids);
  if (members.error) throw new Error(LOAD_ERROR);
  const parsed = z.array(memberRow).safeParse(members.data);
  if (!parsed.success) throw new Error(LOAD_ERROR);

  const emails = new Map<string, string>();
  await Promise.all(
    parsed.data.map(async ({ user_id }) => {
      const { data, error } = await admin.auth.admin.getUserById(user_id);
      if (error || !data.user?.email) return;
      emails.set(user_id, data.user.email);
    }),
  );
  return emails;
}
