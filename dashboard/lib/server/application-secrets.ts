import "server-only";

import { z } from "zod";

import {
  APPLICATION_SECRET_KIND,
  APPLICATION_SECRET_NAME_PATTERN,
  installationModeSchema,
  sealedBoundHostsSchema,
  sealedSecretSchema,
  secretVersionSchema,
  workspaceSettingsSchema,
} from "@/lib/contracts";
import { ARCHIVED_MESSAGE } from "@/lib/installations/archived";
import { setOnMachine } from "@/lib/installations/provider-key";
import { withoutSecret } from "@/lib/settings/secret-change";
import { isSameSettings } from "@/lib/settings/same-settings";

import { createAdminClient } from "./admin-client";
import { getLatestSettings } from "./agent-settings";
import { writeAudit } from "./audit";
import { canManageOrg } from "./manage-access";
import { saveSettings } from "./settings";

// What an owner or admin may do with an application secret on the Keys & access page (#301, ADR 17):
// save its public part in the settings, through the usual settings save, and store the value their
// browser sealed to the machine key with its bound hosts; or remove both. The value never reaches this
// code: what arrives is ciphertext only a machine can open, with what the page shows about it.

const MESSAGES = {
  forbidden: "You are not allowed to do that.",
  archived: ARCHIVED_MESSAGE,
  not_workspaces: "Only an installation in workspace mode has application secrets.",
  invalid: "The sealed value is not one this page could have made. Reload the page and try again.",
  bound_hosts_differ:
    "The value was not sealed for the bound hosts these settings give the secret. Reload the page and enter it again.",
  placeholder_changed:
    "A secret keeps its placeholder when its value is replaced. Reload the page and try again.",
  changed: "The value was changed meanwhile. Reload the page and try again.",
  key_changed: "The machine key changed since this page was opened. Reload the page and try again.",
  key_pending:
    "A new machine key waits for a decision. Confirm or dismiss it above, then enter the value.",
  set_on_machine:
    "This secret is set on the machine, which wins over one saved here: change or remove it there, with secret set or secret remove.",
  audit_failed: "The secret was saved, but it could not be recorded in the audit log.",
  removed_audit_failed: "The secret was removed, but it could not be recorded in the audit log.",
} as const;

/**
 * A refusal the caller can show: its message is safe to display and never carries a value.
 * `settingsVersion` is the settings version saved before the value was refused, if one was.
 */
export class ApplicationSecretError extends Error {
  constructor(
    readonly code: keyof typeof MESSAGES,
    readonly settingsVersion: number | null = null,
  ) {
    super(
      settingsVersion === null
        ? MESSAGES[code]
        : `The settings were saved as version ${settingsVersion}, but the value was not: ${MESSAGES[code]}`,
    );
    this.name = "ApplicationSecretError";
  }
}

/**
 * What the browser sends besides the settings: ciphertext and its non-secret metadata, nothing else.
 * Strict, so a plain value sent in any field is refused before anything is stored.
 */
const sealedInput = z.strictObject({
  name: z.string().regex(APPLICATION_SECRET_NAME_PATTERN),
  version: secretVersionSchema,
  fingerprint: sealedSecretSchema.shape.fingerprint,
  boundHosts: sealedBoundHostsSchema,
  ciphertext: sealedSecretSchema.shape.ciphertext,
});

export type SealedApplicationSecret = z.infer<typeof sealedInput>;

const installationRow = z.object({
  org_id: z.uuid(),
  name: z.string(),
  mode: installationModeSchema.nullable().optional(),
  archived_at: z.string().nullable().optional(),
  // What the machine last reported doing with its secrets: whether one is set on the machine.
  secrets: z.unknown().optional(),
});

const LOOKUP_ERROR = "Could not read the installation.";
const SAVE_ERROR = "Could not save the application secret.";
const REMOVE_ERROR = "Could not remove the application secret.";

/** The installation, once the user is known to manage it. Unknown and forbidden look the same. */
async function authorize(userId: string, installationId: string) {
  if (!z.uuid().safeParse(userId).success || !z.uuid().safeParse(installationId).success) {
    throw new ApplicationSecretError("forbidden");
  }
  const admin = createAdminClient();
  const lookup = await admin
    .from("installations")
    .select("org_id, name, mode, secrets, archived_at")
    .eq("id", installationId)
    .maybeSingle();
  if (lookup.error) throw new Error(LOOKUP_ERROR);
  const installation = installationRow.safeParse(lookup.data);
  if (!installation.success) throw new ApplicationSecretError("forbidden");
  if (!(await canManageOrg(admin, userId, installation.data.org_id))) {
    throw new ApplicationSecretError("forbidden");
  }
  if (installation.data.archived_at) throw new ApplicationSecretError("archived");
  if (installation.data.mode !== "workspaces") throw new ApplicationSecretError("not_workspaces");
  return { admin, orgId: installation.data.org_id, ...installation.data };
}

/**
 * Adds an application secret, or replaces its value: `settings` (the whole next version, with the
 * secret's public part, and the bound hosts added to its roles if the admin chose so) is saved through
 * the usual settings save when it differs from the latest version, then the value the browser sealed,
 * at the version it sealed (the stored one plus one). The value must be sealed for exactly the bound
 * hosts `settings` gives the secret, and a replaced secret keeps its placeholder.
 *
 * Throws ApplicationSecretError for a refusal (with the settings version saved first, if any), or
 * SettingsError when the settings save refuses them; any other error is our failure.
 */
export async function saveApplicationSecret(input: {
  userId: string;
  installationId: string;
  baseVersion: number | null;
  settings: unknown;
  sealed: SealedApplicationSecret;
}): Promise<{ settingsVersion: number | null }> {
  const sealed = sealedInput.safeParse(input.sealed);
  if (!sealed.success) throw new ApplicationSecretError("invalid");
  const settings = workspaceSettingsSchema.safeParse(input.settings);
  if (!settings.success) throw new ApplicationSecretError("invalid");
  const { name, version, fingerprint, boundHosts, ciphertext } = sealed.data;
  const installation = await authorize(input.userId, input.installationId);
  // The machine ignores whatever is saved here while its own is set (ADR 16 §11).
  if (setOnMachine(installation.secrets, APPLICATION_SECRET_KIND, name))
    throw new ApplicationSecretError("set_on_machine");

  // The browser sealed the bound hosts it was shown; they must be the ones the settings give.
  const secret = settings.data.applicationSecrets?.find((candidate) => candidate.name === name);
  if (!secret || [...secret.boundHosts].sort().join(" ") !== boundHosts.join(" ")) {
    throw new ApplicationSecretError("bound_hosts_differ");
  }
  const latest = await getLatestSettings(input.installationId);
  const before =
    latest && "roles" in latest.settings
      ? latest.settings.applicationSecrets?.find((candidate) => candidate.name === name)
      : undefined;
  if (before && before.placeholder !== secret.placeholder) {
    throw new ApplicationSecretError("placeholder_changed");
  }

  let settingsVersion: number | null = null;
  if (!latest || !isSameSettings(latest.settings, settings.data)) {
    settingsVersion = (
      await saveSettings({
        userId: input.userId,
        installationId: input.installationId,
        baseVersion: input.baseVersion,
        settings: settings.data,
      })
    ).version;
  }

  // One statement: the confirmed key, no key waiting, and the version are checked where it is stored.
  const { data, error } = await installation.admin.rpc("save_sealed_secret", {
    p_installation_id: input.installationId,
    p_kind: APPLICATION_SECRET_KIND,
    p_name: name,
    p_version: version,
    p_ciphertext: ciphertext,
    p_fingerprint: fingerprint,
    p_destination: null,
    p_bound_hosts: boundHosts,
    p_user_id: input.userId,
  });
  if (error) throw new Error(SAVE_ERROR);
  if (data === "changed" || data === "key_changed" || data === "key_pending") {
    throw new ApplicationSecretError(data, settingsVersion);
  }
  if (data !== "saved") throw new Error(SAVE_ERROR);

  // Saved: a failure from here on must not read as "try again", which would be refused as changed.
  await writeAudit({
    orgId: installation.orgId,
    actorUserId: input.userId,
    action: "application_secret.saved",
    details: {
      installation_id: input.installationId,
      name: installation.name,
      secret: name,
      version,
      fingerprint,
      bound_hosts: boundHosts,
      // A secret new to the settings, or a new value for one they had (#302).
      added: before === undefined,
    },
  }).catch(() => {
    throw new ApplicationSecretError("audit_failed");
  });
  return { settingsVersion };
}

/**
 * Removes an application secret: its value first (its version stays, so it is never served back),
 * which the machine takes off the broker at its next poll, then its entry in the settings, as a new
 * version of the latest one. It does not revoke the value at the service. A secret set on the machine
 * is changed there only.
 *
 * Throws ApplicationSecretError for a refusal, or SettingsError when the settings save refuses.
 */
export async function removeApplicationSecret(input: {
  userId: string;
  installationId: string;
  name: string;
}): Promise<void> {
  if (!APPLICATION_SECRET_NAME_PATTERN.test(input.name))
    throw new ApplicationSecretError("invalid");
  const installation = await authorize(input.userId, input.installationId);
  if (setOnMachine(installation.secrets, APPLICATION_SECRET_KIND, input.name)) {
    throw new ApplicationSecretError("set_on_machine");
  }
  const { error } = await installation.admin.rpc("remove_sealed_secret", {
    p_installation_id: input.installationId,
    p_kind: APPLICATION_SECRET_KIND,
    p_name: input.name,
    p_user_id: input.userId,
  });
  if (error) throw new Error(REMOVE_ERROR);

  const latest = await getLatestSettings(input.installationId);
  if (
    latest &&
    "roles" in latest.settings &&
    latest.settings.applicationSecrets?.some((secret) => secret.name === input.name)
  ) {
    await saveSettings({
      userId: input.userId,
      installationId: input.installationId,
      baseVersion: latest.version,
      settings: withoutSecret(latest.settings, input.name),
    });
  }
  await writeAudit({
    orgId: installation.orgId,
    actorUserId: input.userId,
    action: "application_secret.removed",
    details: { installation_id: input.installationId, name: installation.name, secret: input.name },
  }).catch(() => {
    throw new ApplicationSecretError("removed_audit_failed");
  });
}
