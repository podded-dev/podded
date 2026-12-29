import type { InstallationMode } from "@/lib/contracts";

/**
 * What an installation runs, from the mode its agent reported and when its machine was last seen.
 * An agent from before workspace mode reports without a mode, and its machine can only run chat. A
 * machine that was never seen has told us nothing: null, which is neither mode.
 */
export function installationMode(
  reported: InstallationMode | null,
  lastSeenAt: string | null,
): InstallationMode | null {
  return reported ?? (lastSeenAt === null ? null : "chat");
}
