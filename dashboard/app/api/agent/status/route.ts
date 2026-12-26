import { after } from "next/server";

import { statusRequestSchema } from "@/lib/contracts";
import { emptyResponse, invalidRequest, noStore, parseJsonBody } from "@/lib/server/agent-http";
import { verifyAgentKey } from "@/lib/server/agent-auth";
import { recordAgentStatus } from "@/lib/server/agent-status";
import { syncDeployments } from "@/lib/server/github-deployments";
import { machineKeyFingerprint } from "@/lib/server/machine-key";
import { redact } from "@/lib/server/redact";

// POST /api/agent/status (Contract 2). The agent reports every 30 to 60 seconds, with its key:
//   204  stored (the installation now shows the reported state and versions)
//   400  not JSON, fails the strict contract schema (unknown field, text over 200 characters, more
//        than 50 checks, ...), a machine key whose fingerprint is not its recipient's, or
//        applied_version names a version this installation does not have
//   401  bad or revoked key
//   413  body over 128 KB
//   429  the key is over its rate limit
//   500  our failure (the agent reports again at its next poll)
//
// After a 401 the agent stops applying and only a new enrollment brings it back: see
// contract/README.md, "Contract 2: behaviour after a 401".
// Every answer is `no-store`.

/**
 * A legitimate report is 50 checks of at most 200 characters, an error of at most 200 and a few
 * short labels: about 14 KB, and about 62 KB in the worst case where every character is escaped
 * in JSON (6 bytes). Anything near this limit is not a report.
 */
const MAX_BODY_BYTES = 128 * 1024;

export async function POST(request: Request): Promise<Response> {
  try {
    // The key first: nobody without one gets the body read, or learns how it is checked.
    const agent = await verifyAgentKey(request);
    if (agent instanceof Response) return noStore(agent);

    const body = await parseJsonBody(request, MAX_BODY_BYTES, statusRequestSchema);
    if (!body.ok) return body.response;
    // The schema checks the shape; this checks that the fingerprint a person will compare is the
    // key's own (ADR 16), so a confirmation can never be for another key than the one shown.
    const machineKey = body.data.machine_key;
    if (machineKey && machineKeyFingerprint(machineKey.recipient) !== machineKey.fingerprint) {
      return invalidRequest([
        { path: "machine_key.fingerprint", message: "The fingerprint is not the recipient's." },
      ]);
    }

    const outcome = await recordAgentStatus(agent.installationId, body.data);
    if (outcome === "unknown_version") {
      return invalidRequest([
        { path: "applied_version", message: "This installation has no such settings version." },
      ]);
    }
    // A preview that now runs or failed gets its GitHub status without waiting for the sweep, which
    // makes the call again if this one fails.
    if (body.data.previews) {
      const { installationId } = agent;
      after(() =>
        syncDeployments(installationId).catch(() =>
          console.error("GitHub deployments could not be synced after a status report"),
        ),
      );
    }
    return emptyResponse(204);
  } catch (error) {
    // Our failure, not the agent's: 500 so it reports again at its next poll. Never 204 or 401,
    // which would tell a healthy agent that its report was stored or that its key is bad.
    console.error("status failed:", redact(error));
    return emptyResponse(500);
  }
}
