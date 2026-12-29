import type { StoredInstallationState } from "@/lib/installation-state";

/** One line of the installations list: the installation plus the newest settings version saved for it. */
export type InstallationRow = {
  id: string;
  name: string;
  state: StoredInstallationState;
  last_seen_at: string | null;
  applied_version: number | null;
  /** The newest settings version saved for it, or null when none was saved yet. */
  desired_version: number | null;
  agent_version: string | null;
  /** When it was archived, or null: an archived installation is only listed when asked for. */
  archived_at: string | null;
};
