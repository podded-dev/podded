import { type Release, RELEASES, changesBetween, isNewer } from "@/lib/releases";

/** What the Release block of an installation shows (ADR 9). */
export type InstallationReleaseView = {
  /** The release the machine reports running, or null when it has reported none. */
  running: string | null;
  /** The release this dashboard offers, or null when it is not configured to offer one. */
  offered: string | null;
  /** Whether the machine could move forward: what is offered is ahead of what it runs. */
  behind: boolean;
  /** What updating would bring, newest first. Empty when there is nothing to say about it. */
  changes: Release[];
  /** A release already chosen for this machine that it is not running yet. */
  pending: { version: string; at: string } | null;
};

/**
 * Turns the three facts about an installation's release - what it runs, what the dashboard offers
 * and what was already chosen for it - into what the page shows.
 *
 * A machine that has reported no release counts as behind: an agent old enough not to report one
 * is old enough to be worth updating, and the alternative is a machine nobody can tell is stale,
 * which is the problem this exists to solve.
 */
export function installationRelease({
  running,
  offered,
  target,
  targetAt,
  catalog = RELEASES,
}: {
  running: string | null;
  offered: string | null;
  target: string | null;
  targetAt: string | null;
  catalog?: Release[];
}): InstallationReleaseView {
  // A target is a version and the moment it was chosen; the database keeps them together, so one
  // without the other is a row we do not trust enough to show.
  const chosen = target !== null && targetAt !== null ? { version: target, at: targetAt } : null;
  return {
    running,
    offered,
    behind: offered !== null && isNewer(offered, running),
    changes: offered === null ? [] : changesBetween(running, offered, catalog),
    pending: chosen && chosen.version !== running ? chosen : null,
  };
}
