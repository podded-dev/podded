import { z } from "zod";

import {
  AGE_RECIPIENT_PATTERN,
  MACHINE_KEY_FINGERPRINT_PATTERN,
  sealedSecretSchema,
  secretVersionSchema,
} from "./agent-api";
import { HOSTNAME_PATTERN, MCP_SERVER_NAME_PATTERN, POD_ID_PATTERN } from "./workspace";

// The connect page's API (#347, ADR 20): what a developer's browser asks and sends through a connect
// link, with no account. Between this dashboard and its own page, so not part of the contracts with
// the agent; strict all the same, so a plain key sent in any field is refused before anything is read.

/** A connect link's token: shown once to whoever made the link, stored as its SHA-256 only. */
export const MCP_CONNECT_TOKEN_PREFIX = "mcl_";
/** The prefix and 32 random bytes in url-safe base64 (lib/server/tokens.ts). */
export const MCP_CONNECT_TOKEN_PATTERN = /^mcl_[A-Za-z0-9_-]{43}$/;

const tokenSchema = z.string().regex(MCP_CONNECT_TOKEN_PATTERN, "This is not a connect link.");
const serverNameSchema = z.string().regex(MCP_SERVER_NAME_PATTERN, "Not an MCP server's name.");

/** POST /api/connect/open: what a link is for. */
export const connectOpenRequestSchema = z.strictObject({ token: tokenSchema });

/** How a developer makes the key the page asks for (the tool catalog's `mcpServers[].token`). */
export const mcpServerTokenSchema = z.strictObject({
  /** What the service calls it: "Personal API key". */
  label: z.string().min(1).max(80),
  /** Where it is made. */
  createUrl: z.url({ protocol: /^https$/ }),
  /** The rights it should have. */
  rights: z.string().min(1).max(400),
});

/** One MCP server of the pod's role, as the page shows it. */
export const connectServerSchema = z.strictObject({
  name: serverNameSchema,
  title: z.string().min(1).max(80),
  /** Where the machine may send the token: sealed with it. */
  host: z.string().regex(HOSTNAME_PATTERN),
  token: mcpServerTokenSchema,
  /** The version to seal: the stored one plus one. */
  version: secretVersionSchema,
  /** Whether a token is stored for this pod already: pasting one replaces it. */
  connected: z.boolean(),
});

/** The 200 answer to POST /api/connect/open. */
export const connectOpenResponseSchema = z.strictObject({
  installation_id: z.uuid(),
  installation_name: z.string(),
  pod_id: z.string().regex(POD_ID_PATTERN),
  expires_at: z.string(),
  /**
   * The confirmed machine key the browser seals to, or null while there is none or one waits for a
   * decision: nothing can be sealed until an administrator decides.
   */
  machine_key: z
    .strictObject({
      recipient: z.string().regex(AGE_RECIPIENT_PATTERN),
      fingerprint: z.string().regex(MACHINE_KEY_FINGERPRINT_PATTERN),
    })
    .nullable(),
  servers: z.array(connectServerSchema),
});

/** One token as the browser sealed it: ciphertext, and what the page showed about it. Never the key. */
export const connectSealedTokenSchema = z.strictObject({
  server: serverNameSchema,
  version: secretVersionSchema,
  fingerprint: sealedSecretSchema.shape.fingerprint,
  ciphertext: sealedSecretSchema.shape.ciphertext,
});

/** POST /api/connect/save: the tokens a developer's browser sealed, and the link that lets them. */
export const connectSaveRequestSchema = z.strictObject({
  token: tokenSchema,
  tokens: z
    .array(connectSealedTokenSchema)
    .min(1, "Paste at least one key.")
    .max(20, "Send at most 20 keys.")
    .refine(
      (tokens) => new Set(tokens.map((token) => token.server)).size === tokens.length,
      "A server is listed twice.",
    ),
});

/** Why tokens were not stored (the link is still usable, except for `link_invalid`). */
export const CONNECT_REFUSALS = [
  "link_invalid",
  "not_in_role",
  "changed",
  "key_changed",
  "key_pending",
] as const;
export type ConnectRefusal = (typeof CONNECT_REFUSALS)[number];

export type ConnectServer = z.infer<typeof connectServerSchema>;
export type ConnectOpenResponse = z.infer<typeof connectOpenResponseSchema>;
export type ConnectSealedToken = z.infer<typeof connectSealedTokenSchema>;
export type McpServerToken = z.infer<typeof mcpServerTokenSchema>;
