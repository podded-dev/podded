import "server-only";

import { z } from "zod";

import {
  type Hardware,
  hardwareSchema,
  type InstallationMode,
  installationModeSchema,
} from "@/lib/contracts";
import { STORED_INSTALLATION_STATES } from "@/lib/installation-state";
import { installationMode } from "@/lib/installations/mode";
import { type ReportedPod, storedPods } from "@/lib/installations/pods";
import { createServerSupabase } from "@/lib/supabase/server";

import { parseStoredSettings, type StoredSettings } from "./stored";

const installationRow = z.object({
  id: z.uuid(),
  name: z.string(),
  // The latest facts the machine reported. Unreadable or missing counts as "unknown", never as an
  // error: the library only uses it to show a badge.
  hardware: hardwareSchema.nullable().catch(null),
  // As the agent reported it: installationMode() says what a missing one means.
  mode: installationModeSchema.nullable().catch(null),
  state: z.enum(STORED_INSTALLATION_STATES),
  // The pods as the agent last reported them (workspace mode), or null until reported.
  pods: z.unknown().transform(storedPods),
});

const versionRow = z.object({ version: z.number().int().min(1), settings: z.unknown() });

const LOAD_ERROR = "Could not load the settings.";

export type InstallationSettings = {
  installation: {
    id: string;
    name: string;
    hardware: Hardware | null;
    /** What it runs (`installationMode`); null until its machine has reported. */
    mode: InstallationMode | null;
    pods: ReportedPod[] | null;
  };
  /**
   * The newest saved version, or null when none was saved yet. Its settings match the contract of
   * one mode: models and groups, or roles and pods. Normally the installation's mode; a page checks
   * (isWorkspaceSettings) and treats the other mode's settings as none.
   */
  latest: { version: number; settings: StoredSettings } | null;
};

/**
 * An installation with its newest saved settings, for the settings page. Reads as the logged-in
 * user (anon key plus session), so row level security decides what is visible: an installation of
 * another organization comes back as null, the same as one that does not exist.
 *
 * A failed or unreadable query throws: showing default settings over saved ones would invite an
 * admin to overwrite them.
 */
export async function loadInstallationSettings(
  installationId: string,
): Promise<InstallationSettings | null> {
  if (!z.uuid().safeParse(installationId).success) return null;
  const supabase = await createServerSupabase();

  const installation = await supabase
    .from("installations")
    .select("id, name, hardware, mode, state, pods")
    .eq("id", installationId)
    .maybeSingle();
  if (installation.error) throw new Error(LOAD_ERROR);
  if (!installation.data) return null;
  const parsedInstallation = installationRow.safeParse(installation.data);
  if (!parsedInstallation.success) throw new Error(LOAD_ERROR);
  const { id, name, hardware, mode, state, pods } = parsedInstallation.data;
  const found = { id, name, hardware, mode: installationMode(mode, state), pods };

  const version = await supabase
    .from("settings_versions")
    .select("version, settings")
    .eq("installation_id", installationId)
    .order("version", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (version.error) throw new Error(LOAD_ERROR);
  if (!version.data) return { installation: found, latest: null };

  const row = versionRow.safeParse(version.data);
  if (!row.success) throw new Error(LOAD_ERROR);
  const settings = parseStoredSettings(row.data.settings);
  if (!settings) throw new Error(LOAD_ERROR);
  return {
    installation: found,
    latest: { version: row.data.version, settings },
  };
}
