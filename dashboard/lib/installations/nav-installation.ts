import type { InstallationMode } from "@/lib/contracts";

/** One installation as the navigation knows it: enough to name it and to build its menu. */
export type NavInstallation = {
  id: string;
  name: string;
  /** What it runs, as its agent reported it; null until reported (then: chat). */
  mode: InstallationMode | null;
};
