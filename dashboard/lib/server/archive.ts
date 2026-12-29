import "server-only";

import { z } from "zod";

import { createAdminClient } from "./admin-client";

// Archiving a revoked installation and restoring it (#14). The database function does all of it in one
// transaction: it checks that the user is an owner or admin of the installation's organization and that
// the installation is revoked, and writes the audit entry with the change, so neither exists alone.

const MESSAGES = {
  forbidden: "You are not allowed to do that.",
  not_revoked: "Revoke this installation's access before archiving it.",
} as const;

/** A refusal the caller can show: its message is safe to display and never names internals. */
export class ArchiveError extends Error {
  constructor(readonly code: keyof typeof MESSAGES) {
    super(MESSAGES[code]);
    this.name = "ArchiveError";
  }
}

const inputSchema = z.object({ userId: z.uuid(), installationId: z.uuid() });
type Input = z.infer<typeof inputSchema>;

/** Calls `fn`. "unchanged" (a second click, another admin just before) is what was asked for: done. */
async function call(
  fn: "archive_installation" | "restore_installation",
  input: Input,
  failure: string,
): Promise<void> {
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) throw new ArchiveError("forbidden");
  const { data, error } = await createAdminClient().rpc(fn, {
    p_installation_id: parsed.data.installationId,
    p_user_id: parsed.data.userId,
  });
  if (error) throw new Error(failure);
  if (data === "forbidden" || data === "not_revoked") throw new ArchiveError(data);
  if (data !== "archived" && data !== "restored" && data !== "unchanged") throw new Error(failure);
}

/**
 * Archives an installation: it leaves the list and the switcher, and its pages become read-only.
 * `userId` must be one the caller verified with Supabase. Throws ArchiveError "not_revoked", or
 * "forbidden", also for an installation that does not exist, so ids cannot be probed.
 */
export async function archiveInstallation(input: Input): Promise<void> {
  await call("archive_installation", input, "Could not archive the installation.");
}

/** Brings an archived installation back to the list, still revoked. Same rules as archiving. */
export async function restoreInstallation(input: Input): Promise<void> {
  await call("restore_installation", input, "Could not restore the installation.");
}
