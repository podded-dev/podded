import { createHash, timingSafeEqual } from "node:crypto";

import { sweepPreviews } from "@/lib/server/github-deliveries";
import { syncAllDeployments } from "@/lib/server/github-deployments";

// POST /api/internal/sweep: the periodic sweep of previews (docs/specs/previews.md §4.5), called
// every minute by a timer on the dashboard's server (docs/deploy.md) with `Authorization: Bearer
// <SWEEP_SECRET>`. It retries GitHub events whose processing failed and deletes what is no longer
// needed (sweepPreviews), then makes the GitHub deployment calls still to make (syncAllDeployments):
// a status for a new state, `inactive` for a preview closed or expired, a call GitHub refused before.
//   204  swept
//   401  no secret, or another one
//   503  SWEEP_SECRET is not set: nobody may sweep
//   500  our failure (the next call tries again)

const answer = (status: number) => new Response(null, { status });

/** Compares in constant time; hashing first makes the lengths equal. */
function sameSecret(given: string, expected: string): boolean {
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(given), digest(expected));
}

export async function POST(request: Request): Promise<Response> {
  const secret = process.env.SWEEP_SECRET;
  if (!secret) return answer(503);

  const match = /^Bearer (.+)$/.exec(request.headers.get("authorization") ?? "");
  if (!match || !sameSecret(match[1], secret)) return answer(401);

  try {
    await sweepPreviews();
    await syncAllDeployments();
    return answer(204);
  } catch {
    console.error("sweep failed");
    return answer(500);
  }
}
