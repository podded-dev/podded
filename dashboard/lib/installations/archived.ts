/**
 * What every write to an installation answers once it is archived (#14): it is history, and read-only
 * until an owner or admin restores it. Said only to someone who manages it, after the role check.
 */
export const ARCHIVED_MESSAGE =
  "This installation is archived, so it is read-only. Restore it first.";
