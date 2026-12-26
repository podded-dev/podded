import "server-only";

import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

// The client's secrets (today: the model gateway's provider key, #186, ADR 11) are kept encrypted
// in the database. The keys that open them live in the dashboard's environment, never in Postgres,
// so a copy of the database is ciphertext and nothing else.
//
// A record is `v<n>:<base64 of IV | tag | ciphertext>`: AES-256-GCM, a fresh 12-byte IV per record
// and the 16-byte authentication tag kept with it, so a changed record fails to open instead of
// returning something else. `v<n>` names the key that sealed it, which is what makes rotation
// possible: add the new key in front, keep the old one until nothing is sealed with it any more.
//
// Losing every key listed loses every secret sealed with it. Back them up somewhere that is not
// the machine the dashboard runs on: see dashboard/docs/deploy.md.

const IV_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32; // AES-256
const VERSION_PATTERN = /^v[1-9][0-9]*$/;
const RECORD_PATTERN = /^(v[1-9][0-9]*):([A-Za-z0-9+/]+={0,2})$/;

/** The environment variable holding the keys, newest first. */
export const SECRET_KEYS_VARIABLE = "CREDENTIAL_KEYS";

export class SecretKeyError extends Error {}

export type SecretKeys = {
  /** The key new records are sealed with. */
  readonly sealWith: string;
  readonly byVersion: ReadonlyMap<string, Buffer>;
};

/**
 * The keys from `v1:<base64>,v2:<base64>` (newest first; the first one seals). Throws
 * SecretKeyError naming only the version that is wrong, never a key value: this message ends up in
 * a log.
 */
export function parseSecretKeys(text: string): SecretKeys {
  const entries = text
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "");
  if (entries.length === 0) {
    throw new SecretKeyError(`${SECRET_KEYS_VARIABLE} is empty: list at least one v<n>:<key>.`);
  }
  const byVersion = new Map<string, Buffer>();
  for (const entry of entries) {
    const separator = entry.indexOf(":");
    const version = separator === -1 ? "" : entry.slice(0, separator);
    if (!VERSION_PATTERN.test(version)) {
      throw new SecretKeyError(
        `${SECRET_KEYS_VARIABLE} holds an entry that does not start with a version such as "v1:".`,
      );
    }
    if (byVersion.has(version)) {
      throw new SecretKeyError(`${SECRET_KEYS_VARIABLE} lists the version ${version} twice.`);
    }
    const key = Buffer.from(entry.slice(separator + 1), "base64");
    if (key.length !== KEY_BYTES) {
      throw new SecretKeyError(
        `The key ${version} must be ${KEY_BYTES} bytes as base64 (openssl rand -base64 32).`,
      );
    }
    byVersion.set(version, key);
  }
  return { sealWith: entries[0].slice(0, entries[0].indexOf(":")), byVersion };
}

/** The keys from the environment. Throws SecretKeyError when none are set. */
export function getSecretKeys(source: NodeJS.ProcessEnv = process.env): SecretKeys {
  const text = source[SECRET_KEYS_VARIABLE];
  if (!text) {
    throw new SecretKeyError(
      `${SECRET_KEYS_VARIABLE} is not set: no secret can be stored or read. See .env.example.`,
    );
  }
  return parseSecretKeys(text);
}

/** `plain` sealed with the newest key, as `v<n>:<base64>`. */
export function sealSecret(plain: string, keys: SecretKeys = getSecretKeys()): string {
  const key = keys.byVersion.get(keys.sealWith);
  if (!key) throw new SecretKeyError(`The key ${keys.sealWith} is not available.`);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return `${keys.sealWith}:${Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString("base64")}`;
}

/**
 * What `sealSecret` sealed. Throws SecretKeyError when the record is malformed, was sealed with a
 * key that is not listed, or does not match its authentication tag.
 */
export function openSecret(sealed: string, keys: SecretKeys = getSecretKeys()): string {
  const found = RECORD_PATTERN.exec(sealed);
  if (!found) throw new SecretKeyError("The stored secret is not a sealed record.");
  const [, version, body64] = found;
  const key = keys.byVersion.get(version);
  if (!key) {
    throw new SecretKeyError(
      `The stored secret was sealed with the key ${version}, which ${SECRET_KEYS_VARIABLE} does not list.`,
    );
  }
  const body = Buffer.from(body64, "base64");
  if (body.length < IV_BYTES + TAG_BYTES) {
    throw new SecretKeyError("The stored secret is too short to be a sealed record.");
  }
  const decipher = createDecipheriv("aes-256-gcm", key, body.subarray(0, IV_BYTES));
  decipher.setAuthTag(body.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
  try {
    return Buffer.concat([
      decipher.update(body.subarray(IV_BYTES + TAG_BYTES)),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    // Only that it did not open: the reason would say something about the key.
    throw new SecretKeyError("The stored secret could not be opened.");
  }
}
