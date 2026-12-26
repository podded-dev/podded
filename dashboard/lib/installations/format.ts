import type { InstallationMode } from "@/lib/contracts";

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** "5 min ago", "Never": how long ago the agent was last heard from, for tables. */
export function formatLastSeen(lastSeenAt: string | Date | null, now: Date): string {
  if (lastSeenAt === null) return "Never";
  const seen = new Date(lastSeenAt).getTime();
  if (Number.isNaN(seen)) return "Never";

  // A clock a little ahead of ours gives a negative age: treat it as just now.
  const age = Math.max(0, Math.floor((now.getTime() - seen) / 1000));
  if (age < MINUTE) return "Just now";
  if (age < HOUR) return `${Math.floor(age / MINUTE)} min ago`;
  if (age < DAY) return `${Math.floor(age / HOUR)} h ago`;
  return `${Math.floor(age / DAY)} d ago`;
}

/** "17 Dec 2026, 09:05": when something happened, for a person to read. */
export function formatDateTime(at: string): string {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return "an unknown time";
  return date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

/**
 * "17 Dec 2026, 09:05 UTC": when something happened or expires, in UTC on purpose, so the server and
 * every browser render the same text, and two people in two time zones read the same hour.
 */
export function formatUtcDateTime(at: string): string {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return "an unknown time";
  const text = date.toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "UTC",
  });
  return `${text} UTC`;
}

/** "6 Nov 2026, 22:30": when something expires, for a person to read. */
export function formatExpiry(expiresAt: string): string {
  return formatDateTime(expiresAt);
}

/**
 * "Chat", "Workspaces": what an installation runs, as its agent reported it. An agent from before
 * workspace mode never reports one, and its machine can only run chat.
 */
export function formatMode(mode: InstallationMode | null): string {
  if (mode === "workspaces") return "Workspaces";
  if (mode === "chat") return "Chat";
  return "Chat (not reported by the agent yet)";
}
