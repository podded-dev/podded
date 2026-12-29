import "server-only";

import { createHash } from "node:crypto";

import { z } from "zod";

import { AGE_RECIPIENT_PATTERN } from "@/lib/contracts";
import { ARCHIVED_MESSAGE } from "@/lib/installations/archived";

import { createAdminClient } from "./admin-client";
import { writeAudit } from "./audit";
import { managedInstallation } from "./installation-access";

// The machine key of a workspace installation (#286, ADR 16): the public half of the age key pair its
// agent made on the machine. The dashboard keeps every key the machine reports, and an owner or admin
// decides about each after comparing its fingerprint with the machine's: confirm it, or dismiss it as
// not this machine's key. Only a confirmed key is ever used to seal secrets for that machine. The
// private half never leaves the machine.

/**
 * What a person compares: the first 32 hex characters of the SHA-256 of the recipient's text, in 8
 * groups of 4. The agent computes the same (contract/README.md, "Contract 2: `machine_key`").
 */
export function machineKeyFingerprint(recipient: string): string {
  const hex = createHash("sha256").update(recipient, "ascii").digest("hex").slice(0, 32);
  return hex.match(/.{4}/g)!.join(" ");
}

const MESSAGES = {
  forbidden: "You are not allowed to do that.",
  archived: ARCHIVED_MESSAGE,
  invalid: "Check the machine key and try again.",
  not_workspaces: "Only an installation in workspace mode has a machine key.",
  changed: "This key is no longer waiting for confirmation: reload the page.",
  audit_failed: "The decision was saved, but it could not be recorded in the audit log.",
} as const;

export type MachineKeyErrorCode = keyof typeof MESSAGES;

/** A refusal the caller can show: its message is safe to display and never names internals. */
export class MachineKeyError extends Error {
  constructor(readonly code: MachineKeyErrorCode) {
    super(MESSAGES[code]);
    this.name = "MachineKeyError";
  }
}

const input = z.object({
  userId: z.uuid(),
  installationId: z.uuid(),
  recipient: z.string().regex(AGE_RECIPIENT_PATTERN),
});

const DECIDE_ERROR = "Could not save the decision about the machine key.";

/** What an owner or admin can decide about a key waiting for a decision. */
const DECISIONS = {
  confirm: { rpc: "confirm_machine_key", action: "machine_key.confirmed" },
  dismiss: { rpc: "dismiss_machine_key", action: "machine_key.dismissed" },
} as const;

/**
 * Decides, for one installation, about a key its agent reported that is still waiting for a decision.
 * The caller must be an owner or admin of the installation's organization. Users have no write access
 * to the table, so that check, in code, is what guards the write.
 */
async function decide(
  decision: keyof typeof DECISIONS,
  args: { userId: string; installationId: string; recipient: string },
): Promise<void> {
  const parsed = input.safeParse(args);
  if (!parsed.success) throw new MachineKeyError("invalid");
  const { userId, installationId, recipient } = parsed.data;

  const admin = createAdminClient();
  const installation = await managedInstallation(admin, userId, installationId);
  if (!installation) throw new MachineKeyError("forbidden");
  if (installation.archived) throw new MachineKeyError("archived");
  if (installation.mode !== "workspaces") throw new MachineKeyError("not_workspaces");
  const { orgId, name } = installation;

  // One statement: only a key still waiting for a decision is changed.
  const { rpc, action } = DECISIONS[decision];
  const { data, error } = await admin.rpc(rpc, {
    p_installation_id: installationId,
    p_recipient: recipient,
    p_user_id: userId,
  });
  if (error || typeof data !== "boolean") throw new Error(DECIDE_ERROR);
  if (!data) throw new MachineKeyError("changed");

  try {
    await writeAudit({
      orgId,
      actorUserId: userId,
      action,
      details: {
        installation_id: installationId,
        name,
        fingerprint: machineKeyFingerprint(recipient),
      },
    });
  } catch {
    throw new MachineKeyError("audit_failed");
  }
}

/**
 * Confirms a key the installation's agent reported, still waiting for a decision: it becomes the key
 * secrets are sealed to, in place of the one confirmed before.
 *
 * Throws MachineKeyError "forbidden", "archived", "invalid", "not_workspaces", "changed" (the key is no longer
 * waiting) or "audit_failed"; any other error is our failure.
 */
export async function confirmMachineKey(args: {
  userId: string;
  installationId: string;
  recipient: string;
}): Promise<void> {
  await decide("confirm", args);
}

/**
 * Dismisses a key the installation's agent reported, still waiting for a decision, as not this
 * machine's key: it is never used, and can never be confirmed. Throws as confirmMachineKey does.
 */
export async function dismissMachineKey(args: {
  userId: string;
  installationId: string;
  recipient: string;
}): Promise<void> {
  await decide("dismiss", args);
}
