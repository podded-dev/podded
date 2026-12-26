// What the cost inputs action answers. In its own file because a "use server" file may only export
// async functions.

export type CostInputsResult = { status: "ok" } | { status: "error"; message: string };
