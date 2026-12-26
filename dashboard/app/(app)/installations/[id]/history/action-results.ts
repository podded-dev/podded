// What the history action answers. In its own file because a "use server" file may only export
// async functions.

export type RestoreSettingsResult =
  { status: "ok"; version: number } | { status: "error"; message: string };
