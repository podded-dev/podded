import {
  type InstallationMode,
  type Settings,
  settingsSchema,
  type WorkspaceSettings,
  workspaceSettingsSchema,
} from "@/lib/contracts";
import { diffSettings, type SettingsDiff } from "@/lib/diff-settings";
import { diffWorkspaceSettings } from "@/lib/diff-workspace-settings";

// A settings version holds the settings of the installation's mode (CONTEXT.md, Settings): models
// and groups in chat mode, roles and pods in workspace mode. Both live in settings_versions with one
// numbering per installation; an installation has one mode, so its versions are all of one kind.

/** The settings of either mode, as saved in a version. */
export type StoredSettings = Settings | WorkspaceSettings;

export function isWorkspaceSettings(settings: StoredSettings): settings is WorkspaceSettings {
  return "roles" in settings;
}

/**
 * The contract the settings of an installation must match. Null (an agent from before workspace
 * mode never reports one) is chat, the only thing such a machine runs.
 */
export function schemaForMode(mode: InstallationMode | null | undefined) {
  return mode === "workspaces" ? workspaceSettingsSchema : settingsSchema;
}

/** Whether `settings` are those of an installation in `mode` (null: chat). */
export function isForMode(settings: StoredSettings, mode: InstallationMode | null): boolean {
  return isWorkspaceSettings(settings) === (mode === "workspaces");
}

/** What the lists of `settings` are called, to say that only their order changed. */
export function listsOf(settings: StoredSettings): string {
  return isWorkspaceSettings(settings) ? "roles or pods" : "models or groups";
}

/** Stored settings checked against the contract of either mode, or null when they match neither. */
export function parseStoredSettings(value: unknown): StoredSettings | null {
  const chat = settingsSchema.safeParse(value);
  if (chat.success) return chat.data;
  const workspace = workspaceSettingsSchema.safeParse(value);
  return workspace.success ? workspace.data : null;
}

/** The same, or null for settings that are not workspace mode's. */
export function parseWorkspaceSettings(value: unknown): WorkspaceSettings | null {
  const settings = parseStoredSettings(value);
  return settings && isWorkspaceSettings(settings) ? settings : null;
}

/**
 * What saving `next` over `previous` changes, whichever the mode. A `previous` of the other mode
 * counts as none: everything in `next` is then listed as added.
 */
export function diffStoredSettings(
  previous: StoredSettings | null,
  next: StoredSettings,
): SettingsDiff {
  if (isWorkspaceSettings(next)) {
    return diffWorkspaceSettings(previous && isWorkspaceSettings(previous) ? previous : null, next);
  }
  return diffSettings(previous && !isWorkspaceSettings(previous) ? previous : null, next);
}
