import "server-only";

import { createAdminClient } from "./admin-client";
import { applyGitHubEvent } from "./github-events";
import type { GitHubEvent } from "./github-webhook";

// The webhook's deliveries (docs/specs/previews.md §4.4, §4.5): stored once by X-GitHub-Delivery so a
// redelivery does nothing, processed after the answer, and retried by the periodic sweep when
// processing failed. A delivery holds the fields extracted from its event until it is processed, then
// nothing.

/** Attempts at processing an event before the sweep gives up on it. */
export const MAX_DELIVERY_ATTEMPTS = 5;
/** How long the sweep waits before retrying: the webhook's own attempt may still be running. */
const RETRY_AFTER_MS = 60_000;
/** How long deliveries are kept, to recognise a redelivery. GitHub redelivers within 3 days. */
const DELIVERIES_KEPT_MS = 7 * 24 * 60 * 60_000;

/** What deliveries need from the database. The default is the service role; tests pass their own. */
export type DeliveryStore = {
  /** "duplicate" when the delivery was already stored. A null payload is stored as processed. */
  insert(deliveryId: string, payload: GitHubEvent | null): Promise<"inserted" | "duplicate">;
  markProcessed(deliveryId: string): Promise<void>;
  markFailed(deliveryId: string): Promise<void>;
  /** Unprocessed deliveries received before a time, with fewer failed attempts than a number. */
  pending(
    receivedBefore: Date,
    maxAttempts: number,
  ): Promise<{ deliveryId: string; payload: GitHubEvent }[]>;
  prune(receivedBefore: Date): Promise<void>;
};

export type DeliveryDeps = {
  store: DeliveryStore;
  apply: (event: GitHubEvent) => Promise<void>;
  now: () => Date;
};

function defaultDeps(): DeliveryDeps {
  return { store: adminStore(), apply: (event) => applyGitHubEvent(event), now: () => new Date() };
}

/** Stores a delivery, or says it was already stored. `event` null: nothing to do with it. */
export function recordDelivery(
  deliveryId: string,
  event: GitHubEvent | null,
  store: DeliveryStore = adminStore(),
): Promise<"inserted" | "duplicate"> {
  return store.insert(deliveryId, event);
}

/**
 * Applies a stored delivery's event, then forgets its fields. A failure is counted and left for the
 * sweep; it never throws, since it runs after the answer, where nobody would catch it.
 */
export async function processDelivery(
  deliveryId: string,
  event: GitHubEvent,
  deps: DeliveryDeps = defaultDeps(),
): Promise<void> {
  try {
    await deps.apply(event);
    await deps.store.markProcessed(deliveryId);
  } catch (error) {
    // Our own words only: the error can come from the database, with values in it.
    console.error("GitHub delivery failed:", error instanceof Error ? error.name : typeof error);
    await deps.store.markFailed(deliveryId).catch(() => {});
  }
}

/**
 * The periodic sweep (§4.5): retries events whose processing failed and deletes deliveries older
 * than 7 days. A preview past its TTL needs nothing stored here: the wanted list leaves it out
 * (wantedPreviews), and a push brings it back. Its GitHub deployment is marked `inactive` by
 * syncAllDeployments, which the sweep route runs next.
 */
export async function sweepPreviews(deps: DeliveryDeps = defaultDeps()): Promise<void> {
  const now = deps.now().getTime();
  const pending = await deps.store.pending(new Date(now - RETRY_AFTER_MS), MAX_DELIVERY_ATTEMPTS);
  for (const { deliveryId, payload } of pending) {
    await processDelivery(deliveryId, payload, deps);
  }
  await deps.store.prune(new Date(now - DELIVERIES_KEPT_MS));
}

// ---------------------------------------------------------------- the database

const UNIQUE_VIOLATION = "23505";
const EVENT_KINDS = new Set<unknown>(["pull_request", "installation", "repositories_removed"]);
const DB_ERROR = "Could not update the GitHub deliveries.";
/** Deliveries retried per sweep: a backlog is worked through a minute at a time. */
const MAX_RETRIES_PER_SWEEP = 100;

function adminStore(): DeliveryStore {
  const admin = createAdminClient();
  const check = ({ error }: { error: unknown }) => {
    if (error) throw new Error(DB_ERROR);
  };
  return {
    async insert(deliveryId, payload) {
      const { error } = await admin.from("github_deliveries").insert({
        delivery_id: deliveryId,
        payload,
        processed_at: payload ? null : new Date().toISOString(),
      });
      if (error?.code === UNIQUE_VIOLATION) return "duplicate";
      if (error) throw new Error(DB_ERROR);
      return "inserted";
    },

    async markProcessed(deliveryId) {
      check(
        await admin
          .from("github_deliveries")
          .update({ processed_at: new Date().toISOString(), payload: null })
          .eq("delivery_id", deliveryId),
      );
    },

    async markFailed(deliveryId) {
      check(await admin.rpc("fail_github_delivery", { p_delivery_id: deliveryId }));
    },

    async pending(receivedBefore, maxAttempts) {
      const { data, error } = await admin
        .from("github_deliveries")
        .select("delivery_id, payload")
        .is("processed_at", null)
        .not("payload", "is", null)
        .lt("received_at", receivedBefore.toISOString())
        .lt("failed_attempts", maxAttempts)
        .order("received_at")
        .limit(MAX_RETRIES_PER_SWEEP);
      if (error) throw new Error(DB_ERROR);
      // The payload is what extractGitHubEvent returned when the delivery came in, written by us
      // alone (no browser role can reach the table); anything of an unknown kind is left alone.
      return (data ?? [])
        .filter((row) => EVENT_KINDS.has(row.payload?.kind))
        .map((row) => ({
          deliveryId: row.delivery_id as string,
          payload: row.payload as GitHubEvent,
        }));
    },

    async prune(receivedBefore) {
      check(
        await admin
          .from("github_deliveries")
          .delete()
          .lt("received_at", receivedBefore.toISOString()),
      );
    },
  };
}
