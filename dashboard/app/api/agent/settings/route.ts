import { connection } from "next/server";

import { settingsQuerySchema } from "@/lib/contracts";
import { emptyResponse, invalidRequest, issuesFrom, noStore } from "@/lib/server/agent-http";
import { verifyAgentKey } from "@/lib/server/agent-auth";
import { getLatestSettings } from "@/lib/server/agent-settings";
import { redact } from "@/lib/server/redact";

// GET /api/agent/settings?known_version=N (Contract 2). The agent polls this with its key:
//   200 { version, settings }  a newer version exists (or the agent claims one that is not ours)
//   304                        known_version equals the newest version
//   204                        nothing saved yet
//   400                        known_version is not a whole number, or the query has anything else
//   401                        bad or revoked key (429 when the key is over its rate limit)
//
// After a 401 the agent stops applying and only a new enrollment brings it back: see
// contract/README.md, "Contract 2: behaviour after a 401".
// Every answer is `no-store`: settings change, and nothing between us and the agent may keep one.

/** The query as an object, or null when a parameter is repeated (which would silently pick one). */
function queryParameters(url: URL): Record<string, string> | null {
  const parameters: Record<string, string> = {};
  for (const key of new Set(url.searchParams.keys())) {
    const values = url.searchParams.getAll(key);
    if (values.length > 1) return null;
    parameters[key] = values[0];
  }
  return parameters;
}

export async function GET(request: Request): Promise<Response> {
  // Answers depend on the request, so this is never prerendered at build time. Prerendering stops
  // by throwing, and the try/catch below would swallow that and log it as our failure: stopping it
  // here, outside the try, lets Next handle its own signal.
  await connection();

  try {
    // The key first: nobody without one learns anything, not even how we read the query.
    const agent = await verifyAgentKey(request);
    if (agent instanceof Response) return noStore(agent);

    const parameters = queryParameters(new URL(request.url));
    if (!parameters) {
      return invalidRequest([
        { path: "known_version", message: "Send known_version at most once." },
      ]);
    }
    const query = settingsQuerySchema.safeParse(parameters);
    if (!query.success) return invalidRequest(issuesFrom(query.error));

    const latest = await getLatestSettings(agent.installationId);
    if (!latest) return emptyResponse(204);
    // Only an exact match means "you have it". An agent that claims a version ahead of ours (a
    // restored database, say) gets ours, so it converges on what the dashboard holds.
    if (query.data.known_version === latest.version) return emptyResponse(304);

    return noStore(Response.json(latest));
  } catch (error) {
    // Our failure, not the agent's: 500 so it tries again later. Never 204 or 401, which would make
    // a healthy agent think there is nothing to apply or that its key is bad.
    console.error("settings failed:", redact(error));
    return emptyResponse(500);
  }
}
