// What the preview actions answer. In its own file because a "use server" file may only export
// async functions.

export type PreviewActionResult = { status: "ok" } | { status: "error"; message: string };
