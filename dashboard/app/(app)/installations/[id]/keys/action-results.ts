// What the machine key actions answer. In its own file because a "use server" file may only export
// async functions.

export type MachineKeyActionResult = { status: "ok" } | { status: "error"; message: string };

/** What the provider key actions answer. Never carries the key, which never reaches the server. */
export type ProviderKeyActionResult = { status: "ok" } | { status: "error"; message: string };

/** What the application secret actions answer. Never carries a value, which never reaches the server. */
export type ApplicationSecretActionResult = { status: "ok" } | { status: "error"; message: string };

/**
 * What making a connect link answers (#347, ADR 20): the link's token, which exists nowhere else and is
 * shown once, and when it expires.
 */
export type ConnectLinkActionResult =
  { status: "ok"; token: string; expiresAt: string } | { status: "error"; message: string };

/** What removing a pod's MCP token answers. */
export type McpTokenActionResult = { status: "ok" } | { status: "error"; message: string };
