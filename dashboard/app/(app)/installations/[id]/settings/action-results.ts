// What the settings action answers. In its own file because a "use server" file may only export
// async functions.

export type SaveSettingsResult =
  { status: "ok"; version: number } | { status: "error"; message: string };
