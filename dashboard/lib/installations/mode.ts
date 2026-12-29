import type { InstallationMode } from "@/lib/contracts";
import type { StoredInstallationState } from "@/lib/installation-state";

/**
 * What an installation runs, from the mode its agent reported and its stored state. An agent from
 * before workspace mode reports without a mode, and its machine can only run chat. A machine that
 * has not reported at all has told us nothing: null, which is neither mode.
 *
 * The state says whether it reported, because only a status report moves it past "connected".
 * `last_seen_at` does not: enrolling sets it, long before the installer starts the agent.
 */
export function installationMode(
  reported: InstallationMode | null,
  state: StoredInstallationState,
): InstallationMode | null {
  if (reported !== null) return reported;
  return state === "pending" || state === "connected" ? null : "chat";
}
