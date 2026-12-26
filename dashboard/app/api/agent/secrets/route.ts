import { connection } from "next/server";

import { verifyAgentKey } from "@/lib/server/agent-auth";
import { emptyResponse, noStore } from "@/lib/server/agent-http";
import { getAgentSecrets } from "@/lib/server/agent-secrets";
import { redact } from "@/lib/server/redact";

// GET /api/agent/secrets (Contract 2, #287, ADR 16). The agent asks on every poll, with its key,
// because saving or removing a secret changes no settings version:
//   200 { installation_id, secrets }  the installation's secrets, each sealed in an administrator's
//                                     browser to the machine key. May be empty.
//   401                               bad or revoked key (429 when the key is over its rate limit)
//   500                               our failure: the agent keeps what it has and asks again
//
// Only ciphertext ever passes here: the dashboard cannot open what it sends. Unknown is not none: only
// a 200 whose list no longer has a secret makes the agent take it off, so a failure here is never
// answered with an empty list.
// Every answer is `no-store`.

export async function GET(request: Request): Promise<Response> {
  // Answers depend on the request, so this is never prerendered at build time (see the settings
  // route for why this sits outside the try).
  await connection();

  try {
    // The key first: nobody without one learns whether an installation has secrets.
    const agent = await verifyAgentKey(request);
    if (agent instanceof Response) return noStore(agent);

    return noStore(Response.json(await getAgentSecrets(agent.installationId)));
  } catch (error) {
    console.error("secrets failed:", redact(error));
    return emptyResponse(500);
  }
}
