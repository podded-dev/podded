import { connectOpenRequestSchema } from "@/lib/contracts";
import { clientAddress, emptyResponse, noStore, parseJsonBody } from "@/lib/server/agent-http";
import { openConnectLink } from "@/lib/server/mcp-connect";
import { createMemoryRateLimiter } from "@/lib/server/rate-limit";
import { redact } from "@/lib/server/redact";

// POST /api/connect/open (#347, ADR 20). What a connect link is for, for the page it opens: the pod,
// the MCP servers of its role and the machine key to seal to. Whoever holds the link has no account:
// the link's token, in the body (never in an address, which servers log), is all they show. Opening
// does not spend the link.

/** A link's token: under a hundred bytes. */
const MAX_BODY_BYTES = 1024;

/**
 * A developer opens their link once or twice; there is no key to count by, only an address. The
 * token's 256 random bits are what protect a link: this only keeps guessing expensive.
 */
const limiter = createMemoryRateLimiter({ limit: 20 });

export async function POST(request: Request): Promise<Response> {
  const limit = limiter.check(clientAddress(request));
  if (!limit.allowed) return emptyResponse(429, { "Retry-After": String(limit.retryAfterSeconds) });

  const body = await parseJsonBody(request, MAX_BODY_BYTES, connectOpenRequestSchema);
  if (!body.ok) return body.response;

  try {
    const opened = await openConnectLink(body.data.token);
    // Unknown, used or expired: the same answer for all of them.
    if (!opened) return noStore(Response.json({ error: "link_invalid" }, { status: 404 }));
    return noStore(Response.json(opened));
  } catch (error) {
    console.error("connect open failed:", redact(error));
    return emptyResponse(500);
  }
}
