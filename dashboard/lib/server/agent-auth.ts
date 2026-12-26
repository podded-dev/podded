import "server-only";

import { timingSafeEqual } from "node:crypto";

import { z } from "zod";

import { AGENT_KEY_PREFIX } from "@/lib/contracts";

import { createAdminClient } from "./admin-client";
import { type RateLimiter, createMemoryRateLimiter } from "./rate-limit";
import { hashToken } from "./tokens";

export type AgentIdentity = { installationId: string; orgId: string };

/** One shared counter for the whole process (see the single-instance note on the limiter). */
const defaultLimiter = createMemoryRateLimiter();

// Agent keys are our own `agk_` plus url-safe base64. Anything else is refused before any lookup.
const BEARER_KEY = new RegExp(`^bearer (${AGENT_KEY_PREFIX}[A-Za-z0-9_-]{1,196})$`, "i");

const credentialRow = z.object({
  key_hash: z.string(),
  revoked_at: z.string().nullable(),
  installations: z.object({ id: z.uuid(), org_id: z.uuid() }),
});

const CHECK_ERROR = "Could not check the agent key.";

/** 401 with no body, the same for every reason, so a caller learns nothing about why. */
function unauthorized() {
  return new Response(null, { status: 401, headers: { "WWW-Authenticate": "Bearer" } });
}

function tooManyRequests(retryAfterSeconds: number) {
  return new Response(null, { status: 429, headers: { "Retry-After": String(retryAfterSeconds) } });
}

function sameHash(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/**
 * Authenticates a request from an agent (`Authorization: Bearer agk_...`).
 *
 * Returns the installation and organization the key belongs to, or the Response to send back: 401
 * for a missing, malformed, unknown or revoked key (always empty and identical), 429 when the key
 * is over its rate limit. A successful check marks the installation as seen just now.
 *
 * Throws when the database cannot be reached or returns a row we do not understand: that is our
 * failure, and answering 401 would make a healthy agent think its key was bad.
 *
 * Only requests that carry a well-formed key are counted. Limiting by client address (for the
 * unauthenticated enroll route) belongs to that route, which is where the address is known.
 */
export async function verifyAgentKey(
  request: Request,
  { limiter = defaultLimiter }: { limiter?: RateLimiter } = {},
): Promise<AgentIdentity | Response> {
  const key = BEARER_KEY.exec(request.headers.get("authorization") ?? "")?.[1];
  if (!key) return unauthorized();

  const hash = hashToken(key);

  // Counted by hash so the plain key is never held as a map key, and before the database is asked.
  const limit = limiter.check(hash);
  if (!limit.allowed) return tooManyRequests(limit.retryAfterSeconds);

  const admin = createAdminClient();
  const found = await admin
    .from("agent_credentials")
    .select("key_hash, revoked_at, installations(id, org_id)")
    .eq("key_hash", hash)
    .maybeSingle();
  if (found.error) throw new Error(CHECK_ERROR);
  if (!found.data) return unauthorized();

  // A row that does not look like our schema is our bug, not a bad key: do not blame the agent.
  const row = credentialRow.safeParse(found.data);
  if (!row.success) throw new Error(CHECK_ERROR);
  // The index lookup already matched, but compare again in constant time rather than trust it.
  if (!sameHash(row.data.key_hash, hash) || row.data.revoked_at !== null) return unauthorized();

  const seen = await admin
    .from("installations")
    .update({ last_seen_at: new Date().toISOString() })
    .eq("id", row.data.installations.id);
  if (seen.error) throw new Error(CHECK_ERROR);

  return { installationId: row.data.installations.id, orgId: row.data.installations.org_id };
}
