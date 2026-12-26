/** How often an agent asks the dashboard for settings and reports status (Contract 2). */
export const POLL_INTERVAL_SECONDS = 60;

/** An installation that has been silent for longer than this (three missed polls) is offline. */
export const OFFLINE_AFTER_SECONDS = 3 * POLL_INTERVAL_SECONDS;

/**
 * The values of the `state` column of `installations` (a test compares this list with the check
 * constraint in the schema migration). "offline" is never stored: it is worked out from the time.
 */
export const STORED_INSTALLATION_STATES = [
  "pending",
  "connected",
  "applying",
  "ok",
  "error",
] as const;
export type StoredInstallationState = (typeof STORED_INSTALLATION_STATES)[number];

export type DisplayState = "pending" | "connected" | "applying" | "error" | "offline";

type InstallationStateInput = {
  state: StoredInstallationState;
  last_seen_at: string | Date | null;
};

/**
 * The state to show for an installation. Pure: the current time comes in as `now`.
 *
 * - pending: never enrolled (the agent has not registered yet).
 * - offline: not heard from for longer than OFFLINE_AFTER_SECONDS, or never since it enrolled. This
 *   wins over the agent's last reported state, which is stale by then.
 * - otherwise what the agent reported: error, applying, or connected (stored as "connected" or "ok").
 */
export function getDisplayState(installation: InstallationStateInput, now: Date): DisplayState {
  if (installation.state === "pending") return "pending";

  if (isSilent(installation.last_seen_at, now)) return "offline";

  if (installation.state === "error") return "error";
  if (installation.state === "applying") return "applying";
  return "connected";
}

/** Whether the agent has not reported for longer than OFFLINE_AFTER_SECONDS, or never has. */
export function isSilent(lastSeenAt: string | Date | null, now: Date): boolean {
  if (lastSeenAt === null) return true;
  const seen = new Date(lastSeenAt).getTime();
  if (Number.isNaN(seen)) return true;
  return now.getTime() - seen > OFFLINE_AFTER_SECONDS * 1000;
}
