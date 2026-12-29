import type { InstallationMode } from "@/lib/contracts";
import type { AttentionCounts } from "@/lib/installations/attention";

/** One installation as the navigation knows it: enough to name it and to build its menu. */
export type NavInstallation = {
  id: string;
  name: string;
  /** What it runs (`installationMode`); null until its machine has reported. */
  mode: InstallationMode | null;
  /** Archived: its pages still have their menu, but the switcher does not offer it. */
  archived: boolean;
  /** How much on it waits for someone, for the numbers in the menu. */
  attention?: AttentionCounts;
};
