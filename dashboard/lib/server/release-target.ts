import "server-only";

import { z } from "zod";

import { ARCHIVED_MESSAGE } from "@/lib/installations/archived";
import { readInstallScriptConfig } from "@/lib/install-script/build";

import { createAdminClient } from "./admin-client";
import { writeAudit } from "./audit";
import { canManageOrg } from "./manage-access";

const MESSAGES = {
  forbidden: "You are not allowed to do that.",
  archived: ARCHIVED_MESSAGE,
  invalid: "Check the installation and try again.",
  no_release: "No release is available to update to yet.",
  audit_failed: "The update was requested, but it could not be recorded in the audit log.",
} as const;

export type ReleaseTargetErrorCode = keyof typeof MESSAGES;

/** A refusal the caller can show: its message is safe to display and never names internals. */
export class ReleaseTargetError extends Error {
  constructor(readonly code: ReleaseTargetErrorCode) {
    super(MESSAGES[code]);
    this.name = "ReleaseTargetError";
  }
}

const input = z.object({ userId: z.uuid(), installationId: z.uuid() });
const installationRow = z.object({
  org_id: z.uuid(),
  name: z.string(),
  archived_at: z.string().nullable().optional(),
});

const WRITE_ERROR = "Could not request the update.";

/**
 * Chooses, for one installation, the release its machine should run: the one this dashboard
 * currently offers (PRIVATE_AI_RELEASE_VERSION and its checksum, the same release /install.sh
 * serves). Nothing is applied here — the agent reads the choice on its next poll and updates itself
 * (ADR 9).
 *
 * There is deliberately no version parameter. The agent runs the package's install.sh as root, so
 * what it is told to install comes from the dashboard's own configuration and from nowhere else; a
 * caller only says which machine. Per installation, never fleet-wide: one machine moves first.
 *
 * The caller must be an owner or admin of the installation's organization. Users have no write
 * access to tables, so that check, in code, is what guards the write below.
 *
 * Returns the release that was chosen. Throws ReleaseTargetError "forbidden", "archived",
 * "invalid", "no_release" or "audit_failed".
 */
export async function setTargetRelease(args: {
  userId: string;
  installationId: string;
}): Promise<{ version: string }> {
  const parsed = input.safeParse(args);
  if (!parsed.success) throw new ReleaseTargetError("invalid");
  const { userId, installationId } = parsed.data;

  // Our own configuration, read before anything is written: with no release to offer there is
  // nothing to record, and a half-filled target is refused by the database anyway.
  const config = readInstallScriptConfig(process.env);
  if (!config) throw new ReleaseTargetError("no_release");

  const admin = createAdminClient();
  const lookup = await admin
    .from("installations")
    .select("org_id, name, archived_at")
    .eq("id", installationId)
    .maybeSingle();
  if (lookup.error) throw new Error(WRITE_ERROR);
  const installation = installationRow.safeParse(lookup.data);
  // An installation that does not exist is refused exactly like one of another organization, so
  // ids cannot be probed from the browser (the same rule as revokeInstallation).
  if (!installation.success) throw new ReleaseTargetError("forbidden");
  const orgId = installation.data.org_id;

  if (!(await canManageOrg(admin, userId, orgId))) throw new ReleaseTargetError("forbidden");
  if (installation.data.archived_at) throw new ReleaseTargetError("archived");

  // The version and the checksum are always written together: one without the other would be a
  // download nothing checks.
  const { error } = await admin
    .from("installations")
    .update({
      target_release_version: config.version,
      target_release_sha256: config.sha256,
      target_release_at: new Date().toISOString(),
    })
    .eq("id", installationId);
  if (error) throw new Error(WRITE_ERROR);

  try {
    await writeAudit({
      orgId,
      actorUserId: userId,
      action: "installation.update_requested",
      details: {
        installation_id: installationId,
        name: installation.data.name,
        release_version: config.version,
      },
    });
  } catch {
    throw new ReleaseTargetError("audit_failed");
  }

  return { version: config.version };
}
