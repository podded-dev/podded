import "server-only";

import { z } from "zod";

import { createAdminClient } from "./admin-client";
import { redact } from "./redact";

export const AUDIT_ACTIONS = [
  "installation.created",
  "installation.revoked",
  "installation.archived",
  "installation.restored",
  "installation.update_requested",
  "settings.saved",
  "settings.restored",
  "gateway.key_saved",
  "gateway.key_removed",
  "application_secret.saved",
  "application_secret.removed",
  "mcp_link.created",
  "mcp_token.connected",
  "mcp_token.removed",
  "cost_inputs.saved",
  "member.invited",
  "member.removed",
  "github.connected",
  "preview.rebuilt",
  "preview.stopped",
  "machine_key.reported",
  "machine_key.confirmed",
  "machine_key.dismissed",
  "blocked_host.dismissed",
] as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[number];

const auditEntrySchema = z.object({
  orgId: z.uuid(),
  actorUserId: z.uuid().nullable(),
  action: z.enum(AUDIT_ACTIONS),
  details: z.record(z.string(), z.unknown()),
});

/** Details are ids, names and versions. Anything bigger is probably content that does not belong here. */
const MAX_DETAILS_BYTES = 8192;

export type AuditEntry = {
  orgId: string;
  /**
   * The user who did it, or null for something the system did. (`machine_key.reported` is written by
   * the database itself, in record_agent_status, with no user: the machine did it. So is
   * `mcp_token.connected`, in connect_mcp_tokens: a pod's developer did it, who has no account.
   * `installation.archived` and `installation.restored` are written by the database too, with the
   * user, in archive_installation and restore_installation.)
   */
  actorUserId: string | null;
  action: AuditAction;
  /** Facts about the action (ids, names, versions). Never secrets or client content. */
  details?: Record<string, unknown>;
};

/**
 * Records who did what in an organization. Writes with the service role: users cannot write to the
 * audit log, so call this from server code after checking the caller's role.
 *
 * `details` goes through redact() first, so a token that ends up there is removed rather than
 * stored. It is still meant for ids, names and versions only.
 *
 * Throws when the entry is invalid or cannot be written. Whether an action may go ahead without
 * its audit entry is the caller's decision, so this does not swallow the failure.
 */
export async function writeAudit(entry: AuditEntry): Promise<void> {
  const parsed = auditEntrySchema.safeParse({ ...entry, details: entry.details ?? {} });
  if (!parsed.success) throw new Error("Invalid audit entry.");

  // Redacted first: the size check below must see what would actually be stored.
  const details = redact(parsed.data.details);
  if (JSON.stringify(details).length > MAX_DETAILS_BYTES) throw new Error("Invalid audit entry.");

  // A failure of the call itself (network) is wrapped as well, so its message, which can name hosts,
  // never reaches the caller.
  const failed = await createAdminClient()
    .from("audit_log")
    .insert({
      org_id: parsed.data.orgId,
      actor_user_id: parsed.data.actorUserId,
      action: parsed.data.action,
      details,
    })
    .then(
      ({ error }) => Boolean(error),
      () => true,
    );
  if (failed) throw new Error("Could not write the audit log.");
}
