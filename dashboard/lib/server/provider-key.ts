import "server-only";

import { z } from "zod";

import {
  installationModeSchema,
  PROVIDER_KEY_KIND,
  PROVIDER_KEY_NAME,
  sealedSecretSchema,
  secretVersionSchema,
  DESTINATION_PATTERN,
} from "@/lib/contracts";
import { ARCHIVED_MESSAGE } from "@/lib/installations/archived";
import { destinationOf, providerKeySetOnMachine } from "@/lib/installations/provider-key";

import { createAdminClient } from "./admin-client";
import { getLatestSettings } from "./agent-settings";
import { writeAudit } from "./audit";
import { clearGatewayProviderKey, hasGatewayProviderKey } from "./credentials";
import { canManageOrg } from "./manage-access";

// What an owner or admin may do with the model gateway's provider key (#287, ADR 16): store the key
// their browser sealed to the machine key, and remove it. The value never reaches this code: what
// arrives is ciphertext only a machine can open, with what the page shows about it (the version, the
// destination, the fingerprint of the key it was sealed to).

const MESSAGES = {
  forbidden: "You are not allowed to do that.",
  archived: ARCHIVED_MESSAGE,
  not_workspaces: "Only an installation in workspace mode has a model gateway.",
  invalid: "The sealed key is not one this page could have made. Reload the page and try again.",
  no_gateway: "Set up the model gateway first.",
  destination_changed:
    "The gateway's address changed since this page was opened. Reload the page and enter the key again.",
  changed: "The key was changed meanwhile. Reload the page and try again.",
  key_changed: "The machine key changed since this page was opened. Reload the page and try again.",
  key_pending:
    "A new machine key waits for a decision. Confirm or dismiss it above, then enter the key.",
  set_on_machine:
    "The key is set on the machine, which wins over one saved here: change it there, with secret set or secret remove.",
  audit_failed: "The key was saved, but it could not be recorded in the audit log.",
  removed_audit_failed: "The key was removed, but it could not be recorded in the audit log.",
} as const;

/** A refusal the caller can show: its message is safe to display and never carries a key. */
export class ProviderKeyError extends Error {
  constructor(readonly code: keyof typeof MESSAGES) {
    super(MESSAGES[code]);
    this.name = "ProviderKeyError";
  }
}

/**
 * What the browser sends: ciphertext and its non-secret metadata, nothing else. Strict, so a plain
 * key sent in any field is refused before anything is stored.
 */
const sealedInput = z.strictObject({
  version: secretVersionSchema,
  fingerprint: sealedSecretSchema.shape.fingerprint,
  destination: z.string().regex(DESTINATION_PATTERN),
  ciphertext: sealedSecretSchema.shape.ciphertext,
});

export type SealedProviderKey = z.infer<typeof sealedInput>;

const installationRow = z.object({
  org_id: z.uuid(),
  name: z.string(),
  mode: installationModeSchema.nullable().optional(),
  archived_at: z.string().nullable().optional(),
  // What the machine last reported doing with its secrets: whether the key is set on the machine.
  secrets: z.unknown().optional(),
});

const LOOKUP_ERROR = "Could not read the installation.";
const SAVE_ERROR = "Could not save the provider key.";
const REMOVE_ERROR = "Could not remove the provider key.";

/** The installation, once the user is known to manage it. Unknown and forbidden look the same. */
async function authorize(userId: string, installationId: string) {
  if (!z.uuid().safeParse(userId).success || !z.uuid().safeParse(installationId).success) {
    throw new ProviderKeyError("forbidden");
  }
  const admin = createAdminClient();
  const lookup = await admin
    .from("installations")
    .select("org_id, name, mode, secrets, archived_at")
    .eq("id", installationId)
    .maybeSingle();
  if (lookup.error) throw new Error(LOOKUP_ERROR);
  const installation = installationRow.safeParse(lookup.data);
  if (!installation.success) throw new ProviderKeyError("forbidden");
  if (!(await canManageOrg(admin, userId, installation.data.org_id))) {
    throw new ProviderKeyError("forbidden");
  }
  return { admin, orgId: installation.data.org_id, ...installation.data };
}

/** The same, to write to it: an archived installation is read-only. */
async function authorizeWrite(userId: string, installationId: string) {
  const installation = await authorize(userId, installationId);
  if (installation.archived_at) throw new ProviderKeyError("archived");
  return installation;
}

/**
 * Stores the provider key an owner or admin's browser sealed, at the version it sealed (the stored
 * one plus one). Refused, with a ProviderKeyError, when it is not for the gateway's current address,
 * not sealed to the confirmed machine key, sealed while a new machine key waits for a decision, or
 * someone saved meanwhile, or while the machine reports the key set on it. Any other error is our
 * failure.
 */
export async function saveProviderKey(input: {
  userId: string;
  installationId: string;
  sealed: SealedProviderKey;
}): Promise<void> {
  const sealed = sealedInput.safeParse(input.sealed);
  if (!sealed.success) throw new ProviderKeyError("invalid");
  const installation = await authorizeWrite(input.userId, input.installationId);
  if (installation.mode !== "workspaces") throw new ProviderKeyError("not_workspaces");
  // The machine ignores whatever is saved here while its own is set (ADR 16 §11).
  if (providerKeySetOnMachine(installation.secrets)) throw new ProviderKeyError("set_on_machine");

  // The browser sealed the destination it was shown; it must still be the gateway's.
  const settings = (await getLatestSettings(input.installationId))?.settings;
  const gateway = settings && "gateway" in settings ? settings.gateway : undefined;
  if (!gateway) throw new ProviderKeyError("no_gateway");
  if (destinationOf(gateway.baseUrl) !== sealed.data.destination) {
    throw new ProviderKeyError("destination_changed");
  }

  // One statement: the confirmed key, no key waiting, and the version are checked where it is stored.
  const { data, error } = await installation.admin.rpc("save_sealed_secret", {
    p_installation_id: input.installationId,
    p_kind: PROVIDER_KEY_KIND,
    p_name: PROVIDER_KEY_NAME,
    p_version: sealed.data.version,
    p_ciphertext: sealed.data.ciphertext,
    p_fingerprint: sealed.data.fingerprint,
    p_destination: sealed.data.destination,
    p_user_id: input.userId,
  });
  if (error) throw new Error(SAVE_ERROR);
  if (data === "changed" || data === "key_changed" || data === "key_pending") {
    throw new ProviderKeyError(data);
  }
  if (data !== "saved") throw new Error(SAVE_ERROR);

  // Saved: a failure from here on must not read as "try again", which would be refused as changed.
  await writeAudit({
    orgId: installation.orgId,
    actorUserId: input.userId,
    action: "gateway.key_saved",
    details: {
      installation_id: input.installationId,
      name: installation.name,
      version: sealed.data.version,
      fingerprint: sealed.data.fingerprint,
    },
  }).catch(() => {
    throw new ProviderKeyError("audit_failed");
  });
}

/**
 * Removes the provider key: the sealed one (its version stays, so a removed key is never served back)
 * and the one saved before keys were sealed, which older agents still collect. The machine takes it
 * off the gateway at its next poll. It does not revoke the key at the provider. A key set on the
 * machine is not this one, and stays: only the machine takes it off (ADR 16 §12).
 */
export async function removeProviderKey(input: {
  userId: string;
  installationId: string;
}): Promise<void> {
  const installation = await authorizeWrite(input.userId, input.installationId);
  const { error } = await installation.admin.rpc("remove_sealed_secret", {
    p_installation_id: input.installationId,
    p_kind: PROVIDER_KEY_KIND,
    p_name: PROVIDER_KEY_NAME,
    p_user_id: input.userId,
  });
  if (error) throw new Error(REMOVE_ERROR);
  await clearGatewayProviderKey(input.installationId);
  await writeAudit({
    orgId: installation.orgId,
    actorUserId: input.userId,
    action: "gateway.key_removed",
    details: { installation_id: input.installationId, name: installation.name },
  }).catch(() => {
    throw new ProviderKeyError("removed_audit_failed");
  });
}

/**
 * Whether a provider key saved before keys were sealed (with CREDENTIAL_KEYS) is still stored: the
 * page then asks for it to be entered again. Never the key.
 */
export async function hasLegacyProviderKey(input: {
  userId: string;
  installationId: string;
}): Promise<boolean> {
  await authorize(input.userId, input.installationId);
  return hasGatewayProviderKey(input.installationId);
}
