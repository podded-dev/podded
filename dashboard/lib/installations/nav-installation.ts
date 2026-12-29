import type { InstallationMode } from "@/lib/contracts";

/** One installation as the navigation knows it: enough to name it and to build its menu. */
export type NavInstallation = {
  id: string;
  name: string;
  /** What it runs (`installationMode`); null while its machine was never seen. */
  mode: InstallationMode | null;
};
