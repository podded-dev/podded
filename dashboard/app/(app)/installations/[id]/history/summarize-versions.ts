import type { InstallationMode } from "@/lib/contracts";
import {
  diffStoredSettings,
  isForMode,
  listsOf,
  parseStoredSettings,
  type StoredSettings,
} from "@/lib/settings/stored";

/** A saved settings version as read from the database, with its author already resolved. */
export type StoredVersion = {
  version: number;
  /** As stored: validated here, because an old version may predate a change of the contract. */
  settings: unknown;
  createdAt: string;
  /** Who saved it (an email), or null when that person is unknown or gone. */
  author: string | null;
};

export type VersionRow = {
  version: number;
  createdAt: string;
  author: string | null;
  summary: string;
  /**
   * The settings when they match the contract of the installation's mode, otherwise null (and the
   * version cannot be restored: the server would refuse it).
   */
  settings: StoredSettings | null;
  isLatest: boolean;
};

const SHOWN_CHANGES = 3;

function summarize(previous: StoredSettings | null | undefined, current: StoredSettings): string {
  if (previous === undefined) return "Changes could not be summarized";
  if (previous === null) return "First version";

  const { changes } = diffStoredSettings(previous, current);
  if (changes.length === 0) return `Order of the ${listsOf(current)} changed`;
  const shown = changes.slice(0, SHOWN_CHANGES);
  const more = changes.length - shown.length;
  return more > 0 ? `${shown.join("; ")}; and ${more} more` : shown.join("; ");
}

/**
 * The history list: newest first, each version summarized against the version saved just before it
 * (not against the latest). Versions are numbered from 1 with no gaps, so "the version before" is
 * the next lower number; the first one has none. A version whose settings do not match the contract
 * has no summary and no settings: it stays in the list (history is never edited) but cannot be
 * restored, and the version after it cannot be summarized. A version of the other mode than `mode`
 * (null: chat) is summarized but cannot be restored either.
 */
export function summarizeVersions(
  versions: readonly StoredVersion[],
  mode: InstallationMode | null = null,
): VersionRow[] {
  const ascending = [...versions].sort((a, b) => a.version - b.version);
  const parsed = new Map<number, StoredSettings | null>(
    ascending.map((v) => [v.version, parseStoredSettings(v.settings)]),
  );
  const latest = ascending.at(-1)?.version;

  return ascending
    .map((v, i): VersionRow => {
      const current = parsed.get(v.version) ?? null;
      const before = ascending[i - 1];
      // null: nothing before it. undefined: something before it that cannot be read.
      const previous = before === undefined ? null : (parsed.get(before.version) ?? undefined);
      return {
        version: v.version,
        createdAt: v.createdAt,
        author: v.author,
        summary:
          current === null ? "These settings could not be read" : summarize(previous, current),
        settings: current && isForMode(current, mode) ? current : null,
        isLatest: v.version === latest,
      };
    })
    .reverse();
}
