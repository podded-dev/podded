import "server-only";

import { createHash, randomBytes } from "node:crypto";

import {
  AGENT_KEY_PREFIX,
  ENROLLMENT_TOKEN_PREFIX,
  MCP_CONNECT_TOKEN_PREFIX,
} from "@/lib/contracts";

type TokenPrefix =
  typeof ENROLLMENT_TOKEN_PREFIX | typeof AGENT_KEY_PREFIX | typeof MCP_CONNECT_TOKEN_PREFIX;
const PREFIXES: readonly string[] = [
  ENROLLMENT_TOKEN_PREFIX,
  AGENT_KEY_PREFIX,
  MCP_CONNECT_TOKEN_PREFIX,
];

const RANDOM_BYTES = 32;

/** SHA-256 of the token as lowercase hex. This is the only form that is ever stored. */
export function hashToken(plain: string): string {
  return createHash("sha256").update(plain).digest("hex");
}

/**
 * A new secret: the prefix plus 32 random bytes (url-safe base64). Show `plain` to its owner once
 * and store only `hash`. The tokens are random, not passwords, so a fast hash is enough: there is
 * nothing to guess and nothing to stretch.
 */
export function generateToken(prefix: TokenPrefix): { plain: string; hash: string } {
  if (!PREFIXES.includes(prefix)) {
    throw new Error("Unknown token prefix.");
  }
  const plain = `${prefix}${randomBytes(RANDOM_BYTES).toString("base64url")}`;
  return { plain, hash: hashToken(plain) };
}
