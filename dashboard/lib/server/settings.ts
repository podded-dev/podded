import "server-only";

import { z } from "zod";

import { type InstallationMode, installationModeSchema } from "@/lib/contracts";
import { ARCHIVED_MESSAGE } from "@/lib/installations/archived";
import {
  diffStoredSettings,
  parseStoredSettings,
  schemaForMode,
  type StoredSettings,
} from "@/lib/settings/stored";

import { createAdminClient } from "./admin-client";
import { writeAudit } from "./audit";

const MESSAGES = {
  forbidden: "You are not allowed to do that.",
  archived: ARCHIVED_MESSAGE,
  invalid: "These settings are not valid. Check them and try again.",
  unchanged: "Nothing changed since the last saved version, so there is nothing to save.",
  conflict:
    "Someone saved newer settings in the meantime. Reload the page to see them, then try again.",
  version_not_found: "That version does not exist.",
  unreadable: "The settings of that version can no longer be read, so it cannot be restored.",
  audit_failed: "The settings were saved, but the change could not be recorded in the audit log.",
  other_mode:
    "These settings are for the other mode (chat or workspace), so they cannot be used on this installation.",
} as const;

export type SettingsErrorCode = keyof typeof MESSAGES;

/** A refusal the caller can show: its message is safe to display and never names internals. */
export class SettingsError extends Error {
  constructor(readonly code: SettingsErrorCode) {
    super(MESSAGES[code]);
    this.name = "SettingsError";
  }
}

const baseInput = z.object({
  userId: z.uuid(),
  installationId: z.uuid(),
  baseVersion: z.number().int().min(1).nullable(),
});
const restoreInput = baseInput.extend({ version: z.number().int().min(1) });
const installationRow = z.object({
  org_id: z.uuid(),
  name: z.string(),
  // Null until the agent reports it (an agent from before workspace mode: chat).
  mode: installationModeSchema.nullable().optional(),
  archived_at: z.string().nullable().optional(),
});
const saveAnswer = z.discriminatedUnion("out_status", [
  z.object({
    out_status: z.literal("saved"),
    out_version: z.number().int().min(1),
    out_previous: z.unknown(),
  }),
  z.object({ out_status: z.literal("conflict") }),
  z.object({ out_status: z.literal("unchanged") }),
  z.object({ out_status: z.literal("not_found") }),
]);
const managerRow = z.object({ role: z.enum(["owner", "admin"]) });
const storedVersionRow = z.object({ settings: z.unknown() });

type Admin = ReturnType<typeof createAdminClient>;

/**
 * Checks, with the service role and in code, that the user may change the settings of the
 * installation: an owner or admin of its organization. Users have no write access to tables, so
 * this is what guards every write below. An installation that does not exist is refused the same
 * way as one the user may not touch, so ids cannot be probed.
 *
 * Also answers the installation's mode, which decides the contract its settings must match. It is
 * read only after the permission check, so the mode of someone else's installation cannot be probed.
 */
async function authorize(
  admin: Admin,
  userId: string,
  installationId: string,
): Promise<{ orgId: string; name: string; mode: InstallationMode | null }> {
  const lookup = await admin
    .from("installations")
    .select("org_id, name, mode, archived_at")
    .eq("id", installationId)
    .maybeSingle();
  if (lookup.error) throw new Error("Could not save the settings.");
  const installation = installationRow.safeParse(lookup.data);
  if (!installation.success) throw new SettingsError("forbidden");
  const orgId = installation.data.org_id;

  const membership = await admin
    .from("memberships")
    .select("role")
    .eq("org_id", orgId)
    .eq("user_id", userId)
    .maybeSingle();
  if (membership.error) throw new Error("Could not check your permissions.");
  if (!managerRow.safeParse(membership.data).success) throw new SettingsError("forbidden");
  if (installation.data.archived_at) throw new SettingsError("archived");

  return { orgId, name: installation.data.name, mode: installation.data.mode ?? null };
}

/**
 * `value` checked against the contract of the installation's mode. Valid settings of the other mode
 * are refused as "other_mode"; anything else as `otherwise`.
 */
function parseForMode(
  mode: InstallationMode | null,
  value: unknown,
  otherwise: "invalid" | "unreadable",
): StoredSettings {
  const parsed = schemaForMode(mode).safeParse(value);
  if (parsed.success) return parsed.data;
  throw new SettingsError(parseStoredSettings(value) ? "other_mode" : otherwise);
}

/**
 * Stores `settings` as the next version and writes the audit entry. The database decides, under a
 * lock and in the same transaction that stores the version, whether it goes ahead: a newer version
 * than `baseVersion` is a "conflict", settings identical to the latest version are "unchanged", and
 * the version number is given there, so two simultaneous saves never share one. History is only
 * ever added to: nothing here updates or deletes a version.
 *
 * `restoredVersion` marks a restore: the audit action is then settings.restored and names it.
 */
async function storeVersion(
  admin: Admin,
  input: {
    userId: string;
    installationId: string;
    baseVersion: number | null;
    orgId: string;
    name: string;
    settings: StoredSettings;
    restoredVersion?: number;
  },
): Promise<{ version: number }> {
  const { data, error } = await admin.rpc("save_settings_version", {
    p_installation_id: input.installationId,
    p_org_id: input.orgId,
    p_settings: input.settings,
    p_created_by: input.userId,
    p_base_version: input.baseVersion,
  });
  if (error) throw new Error("Could not save the settings.");
  const answer = saveAnswer.safeParse(Array.isArray(data) ? data[0] : null);
  if (!answer.success) throw new Error("Could not save the settings.");

  // "not_found": the installation was deleted since the lookup before.
  if (answer.data.out_status === "not_found") throw new SettingsError("forbidden");
  if (answer.data.out_status === "conflict") throw new SettingsError("conflict");
  if (answer.data.out_status === "unchanged") throw new SettingsError("unchanged");
  const version = answer.data.out_version;

  // What the version replaced, read by the database in the same transaction, so the audit entry
  // lists exactly what this save changed. A previous version that no longer matches the contract
  // (or of the other mode) counts as none: everything is then listed as added.
  const previous = parseStoredSettings(answer.data.out_previous);
  const { changes } = diffStoredSettings(previous, input.settings);

  try {
    await writeAudit({
      orgId: input.orgId,
      actorUserId: input.userId,
      action: input.restoredVersion === undefined ? "settings.saved" : "settings.restored",
      details: {
        installation_id: input.installationId,
        name: input.name,
        ...(input.restoredVersion === undefined ? {} : { restored_version: input.restoredVersion }),
        version,
        changes,
      },
    });
  } catch {
    throw new SettingsError("audit_failed");
  }

  return { version };
}

/**
 * Saves new settings for an installation as the next version. The caller must be an owner or admin
 * of the installation's organization (checked here, in code: users cannot write to tables); an
 * installation that does not exist is refused the same way, so ids cannot be probed. The settings
 * are validated with the contract of its mode (chat: models and groups; workspaces: roles and pods).
 *
 * `baseVersion` is the latest version the person saw when they opened the editor (null when there
 * was none). The database decides, under a lock and in the same transaction that stores the new
 * version, whether the save goes ahead: a newer version since then is a "conflict", settings
 * identical to the latest version are "unchanged", and the version number is given there, so two
 * simultaneous saves never share one.
 *
 * Throws SettingsError "forbidden", "archived", "invalid", "other_mode", "unchanged", "conflict", or
 * "audit_failed" (the version stands: saved settings are never taken back because the audit entry
 * failed).
 */
export async function saveSettings(input: {
  userId: string;
  installationId: string;
  baseVersion: number | null;
  settings: unknown;
}): Promise<{ version: number }> {
  const ids = baseInput.safeParse(input);
  if (!ids.success) throw new SettingsError("invalid");
  const { userId, installationId, baseVersion } = ids.data;

  const admin = createAdminClient();
  const { orgId, name, mode } = await authorize(admin, userId, installationId);
  const settings = parseForMode(mode, input.settings, "invalid");

  return storeVersion(admin, {
    userId,
    installationId,
    baseVersion,
    orgId,
    name,
    settings,
  });
}

/**
 * Restores an old version: its settings are saved as a NEW version on top of the latest one, so
 * history is never edited or deleted. Same rules as saveSettings (owner or admin only, a newer
 * version saved since `baseVersion` is a conflict, restoring what is already the latest is
 * "unchanged"), and the audit action is settings.restored.
 *
 * Throws SettingsError "forbidden", "archived", "invalid", "version_not_found", "other_mode", "unreadable"
 * (the old settings no longer match the contract), "unchanged", "conflict", or "audit_failed" (the
 * new version stands).
 */
export async function restoreSettings(input: {
  userId: string;
  installationId: string;
  version: number;
  baseVersion: number | null;
}): Promise<{ version: number }> {
  const ids = restoreInput.safeParse(input);
  if (!ids.success) throw new SettingsError("invalid");
  const { userId, installationId, baseVersion, version: restoredVersion } = ids.data;

  const admin = createAdminClient();
  const { orgId, name, mode } = await authorize(admin, userId, installationId);

  // The installation id is part of the lookup: a version number of another installation is "not found".
  const old = await admin
    .from("settings_versions")
    .select("settings")
    .eq("installation_id", installationId)
    .eq("version", restoredVersion)
    .maybeSingle();
  if (old.error) throw new Error("Could not read that version.");
  const row = storedVersionRow.safeParse(old.data);
  if (!old.data || !row.success) throw new SettingsError("version_not_found");
  const settings = parseForMode(mode, row.data.settings, "unreadable");

  return storeVersion(admin, {
    userId,
    installationId,
    baseVersion,
    orgId,
    name,
    settings,
    restoredVersion,
  });
}
