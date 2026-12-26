import { createHash } from "node:crypto";

import { connection } from "next/server";

import { verifyAgentKey } from "@/lib/server/agent-auth";
import { emptyResponse, noStore } from "@/lib/server/agent-http";
import { getWantedPreviews } from "@/lib/server/agent-previews";
import { redact } from "@/lib/server/redact";

// GET /api/agent/previews (Contract 2, docs/specs/previews.md §5.1). The agent asks on every poll,
// with its key, because pull requests change the wanted previews without a new settings version:
//   200 { previews }  the previews this installation should run now, with an ETag. May be empty.
//   304               If-None-Match matched the ETag: nothing changed
//   401               bad or revoked key (429 when the key is over its rate limit)
//   500               our failure: the agent keeps what runs and asks again at its next poll
//
// Unknown is not none: only a 200 with an empty list makes the agent remove its previews, so a
// failure here is never answered with one.
// Every answer is `no-store`.

/** A strong ETag of the answer: the same list gives the same tag. */
function etagOf(body: string): string {
  return `"${createHash("sha256").update(body).digest("hex").slice(0, 32)}"`;
}

export async function GET(request: Request): Promise<Response> {
  // Answers depend on the request, so this is never prerendered at build time (see the settings
  // route for why this sits outside the try).
  await connection();

  try {
    // The key first: nobody without one learns anything about an installation's pull requests.
    const agent = await verifyAgentKey(request);
    if (agent instanceof Response) return noStore(agent);

    const body = JSON.stringify(await getWantedPreviews(agent.installationId));
    const etag = etagOf(body);
    if (request.headers.get("if-none-match") === etag) {
      return emptyResponse(304, { ETag: etag });
    }
    return noStore(
      new Response(body, { headers: { "Content-Type": "application/json", ETag: etag } }),
    );
  } catch (error) {
    console.error("previews failed:", redact(error));
    return emptyResponse(500);
  }
}
