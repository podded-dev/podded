import { connection } from "next/server";

import { verifyAgentKey } from "@/lib/server/agent-auth";
import { getAgentCredentials } from "@/lib/server/agent-credentials";
import { emptyResponse, noStore } from "@/lib/server/agent-http";
import { CredentialError } from "@/lib/server/credentials";
import { SecretKeyError } from "@/lib/server/secret-box";

// GET /api/agent/credentials (Contract 2). The agent asks on every settings poll, with its key:
//   200 { gateway_provider_key }  the client's key for the model gateway's provider (#186, ADR 11)
//   204                           this installation needs no secret (no gateway, or no key saved)
//   401                           bad or revoked key (429 when the key is over its rate limit)
//   500                           our failure (the agent asks again at its next poll)
//
// Its own answer rather than a field of the settings: settings are numbered versions kept for good,
// and the agent is told `304` when it already has the newest one, which would strand a key the
// client has just replaced. Asked every poll, so taking a key back reaches the machine in a minute.
//
// The key is opaque here and in the agent, which writes it into a Secret without reading it. That
// is what lets the delivery become client-side encryption later (the browser sealing it to the
// installation's own public key) without changing anything else.
//
// The query string is ignored rather than refused: there is nothing to ask for, and an agent from a
// later version adding a hint must not get a 400 from an older dashboard.
// Every answer is `no-store`: nothing between us and the agent may keep a secret.

/**
 * What may be written to the log about a failure here. Our own errors say what went wrong in words
 * we chose; anything else only gets to say what kind of error it was, because an error from code
 * that was handling a key can quote it (redact() cannot know a client's provider key by sight).
 */
function safeReason(error: unknown): string {
  if (error instanceof CredentialError || error instanceof SecretKeyError) return error.message;
  return error instanceof Error ? error.name : typeof error;
}

export async function GET(request: Request): Promise<Response> {
  // Answers depend on the request, so this is never prerendered at build time. Prerendering stops
  // by throwing, and the try/catch below would swallow that and log it as our failure: stopping it
  // here, outside the try, lets Next handle its own signal.
  await connection();

  try {
    // The key first: nobody without one learns whether an installation exists, let alone its secrets.
    const agent = await verifyAgentKey(request);
    if (agent instanceof Response) return noStore(agent);

    const credentials = await getAgentCredentials(agent.installationId);
    if (!credentials) return emptyResponse(204);

    return noStore(Response.json(credentials));
  } catch (error) {
    // Our failure, not the agent's: 500 so it asks again later. Never 204, which would tell a
    // machine that its client has taken the key back, and remove a working one from its gateway.
    console.error("credentials failed:", safeReason(error));
    return emptyResponse(500);
  }
}
