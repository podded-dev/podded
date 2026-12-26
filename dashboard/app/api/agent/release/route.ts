import { connection } from "next/server";

import { emptyResponse, noStore } from "@/lib/server/agent-http";
import { verifyAgentKey } from "@/lib/server/agent-auth";
import { getTargetRelease } from "@/lib/server/agent-release";
import { redact } from "@/lib/server/redact";

// GET /api/agent/release (Contract 2). The agent asks on every settings poll, with its key:
//   200 { version, sha256, url }  the release a client chose for this installation (ADR 9)
//   204                           nobody has chosen one: keep running what is installed
//   401                           bad or revoked key (429 when the key is over its rate limit)
//   500                           our failure (the agent asks again at its next poll)
//
// The dashboard never connects to a machine, so this only states an intent: the agent downloads the
// package, refuses it unless it hashes to `sha256`, and runs its installer itself. Nothing here
// comes from the request, not even the installation: that is the one the key belongs to.
//
// The query string is ignored rather than refused: there is nothing to ask for, and an agent from a
// later version adding a hint must not get a 400 from an older dashboard.
// Every answer is `no-store`: a target changes, and nothing between us and the agent may keep one.

export async function GET(request: Request): Promise<Response> {
  // Answers depend on the request, so this is never prerendered at build time. Prerendering stops
  // by throwing, and the try/catch below would swallow that and log it as our failure: stopping it
  // here, outside the try, lets Next handle its own signal.
  await connection();

  try {
    // The key first: nobody without one learns whether an installation exists, let alone its release.
    const agent = await verifyAgentKey(request);
    if (agent instanceof Response) return noStore(agent);

    const release = await getTargetRelease(agent.installationId);
    if (!release) return emptyResponse(204);

    return noStore(Response.json(release));
  } catch (error) {
    // Our failure, not the agent's: 500 so it asks again later. Never 204, which would tell a
    // machine that is waiting for an update that there is nothing to install.
    console.error("release failed:", redact(error));
    return emptyResponse(500);
  }
}
