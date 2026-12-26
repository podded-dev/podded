import { after } from "next/server";

import { readBoundedText } from "@/lib/server/agent-http";
import { getWebhookSecret } from "@/lib/server/github-app";
import { processDelivery, recordDelivery } from "@/lib/server/github-deliveries";
import { extractGitHubEvent, verifySignature } from "@/lib/server/github-webhook";

// POST /api/github/webhook: the Podded App's events (docs/specs/previews.md §4.4), in this order:
//   1. the raw body, at most 1 MiB (413), signed with the webhook secret (401, nothing stored)
//   2. the delivery stored by X-GitHub-Delivery, with the few fields previews need from the event;
//      a redelivery is answered 200 and does nothing
//   3. 202, and the event processed after the answer (after()), well within GitHub's 10 seconds.
//      A failure there is retried by the sweep (/api/internal/sweep).
// 503 when no webhook secret is configured: nothing can be verified, so nothing is accepted.
// 500 when the delivery cannot be stored: GitHub marks it failed and it can be redelivered.

const MAX_BODY_BYTES = 1024 * 1024;
/** GitHub's delivery ids are GUIDs; anything short and plain is accepted, nothing else. */
const DELIVERY_ID = /^[A-Za-z0-9-]{1,100}$/;

const answer = (status: number) => new Response(null, { status });

export async function POST(request: Request): Promise<Response> {
  const secret = getWebhookSecret();
  if (!secret) {
    console.error("GitHub webhook: GITHUB_WEBHOOK_SECRET is not set");
    return answer(503);
  }

  const body = await readBoundedText(request, MAX_BODY_BYTES);
  if (body === null) return answer(413);
  if (!verifySignature(secret, body, request.headers.get("x-hub-signature-256"))) {
    return answer(401);
  }

  const deliveryId = request.headers.get("x-github-delivery") ?? "";
  if (!DELIVERY_ID.test(deliveryId)) return answer(400);
  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch {
    return answer(400);
  }
  const event = extractGitHubEvent(request.headers.get("x-github-event"), payload);

  try {
    if ((await recordDelivery(deliveryId, event)) === "duplicate") return answer(200);
  } catch {
    console.error("GitHub webhook: could not store the delivery");
    return answer(500);
  }
  if (event) after(() => processDelivery(deliveryId, event));
  return answer(202);
}
