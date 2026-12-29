import "server-only";

import { z } from "zod";

import { aliasSchema, HOSTNAME_PATTERN } from "@/lib/contracts";
import { ARCHIVED_MESSAGE } from "@/lib/installations/archived";

import { createAdminClient } from "./admin-client";
import { writeAudit } from "./audit";
import { type ManagedInstallation, managedInstallation } from "./installation-access";

// Blocked hosts (#315): a host the egress proxy refused a pod is a request, which an owner or admin
// allows for the pod's role through the usual settings review (a new settings version), or dismisses
// here. A dismissal hides the host for that role until a pod is refused it again, and follows the role
// when it is renamed; it allows nothing.

const MESSAGES = {
  forbidden: "You are not allowed to do that.",
  archived: ARCHIVED_MESSAGE,
  invalid: "Check the host and try again.",
  not_workspaces: "Only an installation in workspace mode has roles.",
  audit_failed: "The host was dismissed, but it could not be recorded in the audit log.",
} as const;

export type BlockedHostErrorCode = keyof typeof MESSAGES;

/** A refusal the caller can show: its message is safe to display and never names internals. */
export class BlockedHostError extends Error {
  constructor(readonly code: BlockedHostErrorCode) {
    super(MESSAGES[code]);
    this.name = "BlockedHostError";
  }
}

const dismissInput = z.object({
  userId: z.uuid(),
  installationId: z.uuid(),
  role: aliasSchema,
  host: z.string().regex(HOSTNAME_PATTERN),
  // The last time the page showed for that host and role, as the agent reported it.
  through: z.iso.datetime({ offset: true }),
});
const renameInput = z.object({
  userId: z.uuid(),
  installationId: z.uuid(),
  from: aliasSchema,
  to: aliasSchema,
});

const WRITE_ERROR = "Could not save the blocked hosts dismissed.";

/**
 * The workspace installation `userId` may manage. Users have no write access to the dismissals, so this
 * check, in code, guards every write.
 */
async function workspaceInstallation(
  admin: ReturnType<typeof createAdminClient>,
  userId: string,
  installationId: string,
): Promise<ManagedInstallation> {
  const installation = await managedInstallation(admin, userId, installationId);
  if (!installation) throw new BlockedHostError("forbidden");
  if (installation.archived) throw new BlockedHostError("archived");
  if (installation.mode !== "workspaces") throw new BlockedHostError("not_workspaces");
  return installation;
}

/**
 * Dismisses a blocked host for a role of one installation, through `through`: it shows again once a
 * pod is refused it after that. The caller must be an owner or admin of the installation's
 * organization.
 *
 * Throws BlockedHostError "forbidden", "archived", "invalid", "not_workspaces" or "audit_failed"; any other error is
 * our failure.
 */
export async function dismissBlockedHost(args: {
  userId: string;
  installationId: string;
  role: string;
  host: string;
  through: string;
}): Promise<void> {
  const parsed = dismissInput.safeParse(args);
  if (!parsed.success) throw new BlockedHostError("invalid");
  const { userId, installationId, role, host, through } = parsed.data;

  const admin = createAdminClient();
  const { orgId, name } = await workspaceInstallation(admin, userId, installationId);
  const { error } = await admin.rpc("dismiss_blocked_host", {
    p_installation_id: installationId,
    p_role: role,
    p_host: host,
    p_through: through,
    p_user_id: userId,
  });
  if (error) throw new Error(WRITE_ERROR);

  try {
    await writeAudit({
      orgId,
      actorUserId: userId,
      action: "blocked_host.dismissed",
      details: { installation_id: installationId, name, role, host },
    });
  } catch {
    throw new BlockedHostError("audit_failed");
  }
}

/**
 * Moves the hosts dismissed for role `from` to its new name `to`, once a version renaming it was saved
 * (the save is in the audit log). Same rules and errors as dismissBlockedHost, but no audit entry.
 */
export async function followRenamedRole(args: {
  userId: string;
  installationId: string;
  from: string;
  to: string;
}): Promise<void> {
  const parsed = renameInput.safeParse(args);
  if (!parsed.success) throw new BlockedHostError("invalid");
  const { userId, installationId, from, to } = parsed.data;

  const admin = createAdminClient();
  await workspaceInstallation(admin, userId, installationId);
  const { error } = await admin.rpc("rename_blocked_host_dismissals", {
    p_installation_id: installationId,
    p_from: from,
    p_to: to,
  });
  if (error) throw new Error(WRITE_ERROR);
}
