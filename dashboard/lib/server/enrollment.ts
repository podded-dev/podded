import "server-only";

import { z } from "zod";

import { AGENT_KEY_PREFIX, ENROLLMENT_TOKEN_PREFIX } from "@/lib/contracts";

import { ARCHIVED_MESSAGE } from "@/lib/installations/archived";
import { installationNameSchema } from "@/lib/installations/name";

import { createAdminClient } from "./admin-client";
import { writeAudit } from "./audit";
import { canManageOrg } from "./manage-access";
import { generateToken, hashToken } from "./tokens";

export const ENROLLMENT_TOKEN_TTL_SECONDS = 24 * 60 * 60;

const MESSAGES = {
  forbidden: "You are not allowed to do that.",
  archived: ARCHIVED_MESSAGE,
  invalid: "Check the name and try again.",
  audit_failed: "The change was made, but it could not be recorded in the audit log.",
} as const;

export type EnrollmentErrorCode = keyof typeof MESSAGES;

/** A refusal the caller can show: its message is safe to display and never names internals. */
export class EnrollmentError extends Error {
  constructor(readonly code: EnrollmentErrorCode) {
    super(MESSAGES[code]);
    this.name = "EnrollmentError";
  }
}

const createInput = z.object({
  userId: z.uuid(),
  orgId: z.uuid(),
  name: installationNameSchema,
});
const revokeInput = z.object({ userId: z.uuid(), installationId: z.uuid() });

const createdRow = z.object({ installation_id: z.uuid(), expires_at: z.string() });
const enrolledRow = z.object({ installation_id: z.uuid() });
const consumedRow = z.object({ installation_id: z.uuid(), org_id: z.uuid() });
const installationRow = z.object({
  org_id: z.uuid(),
  name: z.string(),
  archived_at: z.string().nullable().optional(),
});

// The plain token is `enr_` plus url-safe base64, and never longer than the contract allows.
const TOKEN_FORMAT = new RegExp(`^${ENROLLMENT_TOKEN_PREFIX}[A-Za-z0-9_-]{1,196}$`);

type Admin = ReturnType<typeof createAdminClient>;

/** canManageOrg, refusing as this module does. It guards every write below. */
async function assertCanManage(admin: Admin, userId: string, orgId: string): Promise<void> {
  if (!(await canManageOrg(admin, userId, orgId))) throw new EnrollmentError("forbidden");
}

/**
 * Creates an installation (state `pending`) and its enrollment token: valid 24 hours, single use.
 * Returns the plain token, which exists nowhere else and is never shown again; only its SHA-256
 * hash is stored. The caller must be an owner or admin of the organization.
 *
 * Throws EnrollmentError "forbidden" or "invalid", or "audit_failed" (the installation is removed
 * again in that case: an administrative action that cannot be recorded does not stand).
 */
export async function createInstallation(input: {
  userId: string;
  orgId: string;
  name: string;
}): Promise<{ installationId: string; token: string; expiresAt: string }> {
  const parsed = createInput.safeParse(input);
  if (!parsed.success) throw new EnrollmentError("invalid");
  const { userId, orgId, name } = parsed.data;

  const admin = createAdminClient();
  await assertCanManage(admin, userId, orgId);

  const { plain, hash } = generateToken(ENROLLMENT_TOKEN_PREFIX);
  const { data, error } = await admin.rpc("create_installation", {
    p_org_id: orgId,
    p_name: name,
    p_token_hash: hash,
    p_ttl_seconds: ENROLLMENT_TOKEN_TTL_SECONDS,
  });
  const row = createdRow.safeParse(Array.isArray(data) ? data[0] : null);
  if (error || !row.success) throw new Error("Could not create the installation.");

  try {
    await writeAudit({
      orgId,
      actorUserId: userId,
      action: "installation.created",
      details: { installation_id: row.data.installation_id, name },
    });
  } catch {
    // Best effort: the token was never returned, so removing the installation (its token goes with
    // it) leaves nothing half-created.
    await admin.from("installations").delete().eq("id", row.data.installation_id);
    throw new EnrollmentError("audit_failed");
  }

  return { installationId: row.data.installation_id, token: plain, expiresAt: row.data.expires_at };
}

/**
 * Spends an enrollment token and returns the installation it was for, or null when the token is
 * unknown, expired or already used (the caller cannot tell which). One database statement decides,
 * so two simultaneous calls with the same token succeed only once.
 *
 * Throws when the database cannot be reached: that is our failure, not a bad token.
 *
 * The enroll endpoint does not use this: it needs the token spent in the same transaction that
 * creates the agent key, so it calls enrollAgent() instead. This stays as the plain, tested way to
 * spend a token on its own.
 */
export async function consumeEnrollmentToken(
  plain: string,
): Promise<{ installationId: string; orgId: string } | null> {
  if (!TOKEN_FORMAT.test(plain)) return null;

  const { data, error } = await createAdminClient().rpc("consume_enrollment_token", {
    p_token_hash: hashToken(plain),
  });
  if (error || !Array.isArray(data)) throw new Error("Could not check the enrollment token.");
  if (data.length === 0) return null;

  const row = consumedRow.safeParse(data[0]);
  if (!row.success) throw new Error("Could not check the enrollment token.");
  return { installationId: row.data.installation_id, orgId: row.data.org_id };
}

/**
 * An agent's first call: spends the enrollment token, creates the agent key and marks the
 * installation connected with the versions the agent reported, all in one database transaction
 * (a revoke that lands in the middle then still finds the key to revoke).
 *
 * Returns the installation and the new agent key, in plain text for the one response that hands it
 * to the agent: only its SHA-256 hash is stored. Returns null when the token is unknown, expired,
 * already used or belongs to a revoked installation (the caller cannot tell which).
 *
 * Throws when the database cannot be reached: that is our failure, not a bad token.
 */
export async function enrollAgent(input: {
  token: string;
  agentVersion: string;
  chartVersion: string;
}): Promise<{ installationId: string; agentKey: string } | null> {
  if (!TOKEN_FORMAT.test(input.token)) return null;

  const key = generateToken(AGENT_KEY_PREFIX);
  const { data, error } = await createAdminClient().rpc("enroll_installation", {
    p_token_hash: hashToken(input.token),
    p_key_hash: key.hash,
    p_agent_version: input.agentVersion,
    p_chart_version: input.chartVersion,
  });
  if (error || !Array.isArray(data)) throw new Error("Could not enroll the agent.");
  if (data.length === 0) return null;

  const row = enrolledRow.safeParse(data[0]);
  if (!row.success) throw new Error("Could not enroll the agent.");
  return { installationId: row.data.installation_id, agentKey: key.plain };
}

/**
 * Revokes an installation: its agent keys stop working and an enrollment token it has not used
 * yet is spent. The caller must be an owner or admin of the installation's organization; an
 * installation that does not exist is refused the same way, so ids cannot be probed.
 *
 * Throws EnrollmentError "forbidden", "archived" or "invalid", or "audit_failed" (the revocation stands: a
 * revoked key is never restored just because the audit entry failed).
 */
export async function revokeInstallation(input: {
  userId: string;
  installationId: string;
}): Promise<void> {
  const parsed = revokeInput.safeParse(input);
  if (!parsed.success) throw new EnrollmentError("invalid");
  const { userId, installationId } = parsed.data;

  const admin = createAdminClient();
  const lookup = await admin
    .from("installations")
    .select("org_id, name, archived_at")
    .eq("id", installationId)
    .maybeSingle();
  if (lookup.error) throw new Error("Could not revoke the installation.");
  const installation = installationRow.safeParse(lookup.data);
  if (!installation.success) throw new EnrollmentError("forbidden");
  const orgId = installation.data.org_id;

  await assertCanManage(admin, userId, orgId);
  // Archived, so revoked already: nothing to do but add to its history.
  if (installation.data.archived_at) throw new EnrollmentError("archived");

  const { data, error } = await admin.rpc("revoke_installation", {
    p_installation_id: installationId,
    p_org_id: orgId,
  });
  if (error) throw new Error("Could not revoke the installation.");
  if (data !== true) throw new EnrollmentError("forbidden");

  try {
    await writeAudit({
      orgId,
      actorUserId: userId,
      action: "installation.revoked",
      details: { installation_id: installationId, name: installation.data.name },
    });
  } catch {
    throw new EnrollmentError("audit_failed");
  }
}
