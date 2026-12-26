import { connectSaveRequestSchema } from "@/lib/contracts";
import { clientAddress, emptyResponse, noStore, parseJsonBody } from "@/lib/server/agent-http";
import { connectTokens, McpConnectError } from "@/lib/server/mcp-connect";
import { createMemoryRateLimiter } from "@/lib/server/rate-limit";
import { redact } from "@/lib/server/redact";

// POST /api/connect/save (#347, ADR 20). The tokens a developer's browser sealed to the machine key
// through a connect link: ciphertext and what the page showed about it, never a key (the schema is
// strict, so a plain one in any field is refused before anything is stored). Storing spends the link.

/** Twenty sealed keys at most, each at most 16384 characters, and their few fields. */
const MAX_BODY_BYTES = 400_000;

/** As for opening: an address is all there is to count by. */
const limiter = createMemoryRateLimiter({ limit: 20 });

export async function POST(request: Request): Promise<Response> {
  const limit = limiter.check(clientAddress(request));
  if (!limit.allowed) return emptyResponse(429, { "Retry-After": String(limit.retryAfterSeconds) });

  const body = await parseJsonBody(request, MAX_BODY_BYTES, connectSaveRequestSchema);
  if (!body.ok) return body.response;

  try {
    await connectTokens(body.data);
    return noStore(Response.json({ status: "saved" }));
  } catch (error) {
    if (error instanceof McpConnectError) {
      // A link that no longer works is gone for good; anything else the developer can act on, and the
      // link still works.
      const status = error.code === "link_invalid" ? 404 : 409;
      return noStore(Response.json({ error: error.code, message: error.message }, { status }));
    }
    console.error("connect save failed:", redact(error));
    return emptyResponse(500);
  }
}
