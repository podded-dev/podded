import { enrollRequestSchema } from "@/lib/contracts";
import { clientAddress, emptyResponse, noStore, parseJsonBody } from "@/lib/server/agent-http";
import { enrollAgent } from "@/lib/server/enrollment";
import { createMemoryRateLimiter } from "@/lib/server/rate-limit";
import { redact } from "@/lib/server/redact";

// POST /api/agent/enroll (Contract 2). The agent's first call: no session, no key yet, the
// enrollment token is in the body. Everything that can be refused is refused before the database.

/** An enrollment body is two short labels and a token: a few hundred bytes. */
const MAX_BODY_BYTES = 4096;

/**
 * Enrollment happens once per machine, so a retrying agent is far below this; it is lower than the
 * default 60 a minute because there is no key to count by, only an address (clientAddress: the token's
 * entropy is what protects enrollment).
 */
const limiter = createMemoryRateLimiter({ limit: 20 });

export async function POST(request: Request): Promise<Response> {
  // Before anything is read or looked up, so a flood costs almost nothing.
  const limit = limiter.check(clientAddress(request));
  if (!limit.allowed) return emptyResponse(429, { "Retry-After": String(limit.retryAfterSeconds) });

  const body = await parseJsonBody(request, MAX_BODY_BYTES, enrollRequestSchema);
  if (!body.ok) return body.response;

  try {
    const enrolled = await enrollAgent({
      token: body.data.token,
      agentVersion: body.data.agent_version,
      chartVersion: body.data.chart_version,
    });
    // Unknown, expired, already used or revoked: the same empty answer for all of them.
    //
    // This includes an agent whose first request succeeded but whose response was lost: its retry
    // finds the token spent. The key was shown once and is gone, so the administrator has to add
    // the installation again (a new token); we cannot hand the same key out twice.
    if (!enrolled) return emptyResponse(401);

    // The body holds a key that is shown once: no cache, no proxy, no browser may keep it.
    return noStore(
      Response.json({ installation_id: enrolled.installationId, agent_key: enrolled.agentKey }),
    );
  } catch (error) {
    // Our failure, not the agent's: 500 so it retries with the same token (nothing was spent, the
    // whole enrollment is one transaction), never 401 (it would drop a good token).
    console.error("enroll failed:", redact(error));
    return emptyResponse(500);
  }
}
