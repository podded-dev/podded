import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  type DeliveryStore,
  MAX_DELIVERY_ATTEMPTS,
  processDelivery,
  recordDelivery,
  sweepPreviews,
} from "./github-deliveries";
import type { GitHubEvent } from "./github-webhook";

const NOW = new Date("2026-12-10T12:00:00Z");
const EVENT: GitHubEvent = { kind: "installation", action: "suspend", installationId: 4242 };

type Delivery = {
  payload: GitHubEvent | null;
  receivedAt: Date;
  processedAt: Date | null;
  failedAttempts: number;
};

class FakeStore implements DeliveryStore {
  deliveries = new Map<string, Delivery>();

  async insert(deliveryId: string, payload: GitHubEvent | null) {
    if (this.deliveries.has(deliveryId)) return "duplicate" as const;
    this.deliveries.set(deliveryId, {
      payload,
      receivedAt: NOW,
      processedAt: payload ? null : NOW,
      failedAttempts: 0,
    });
    return "inserted" as const;
  }
  async markProcessed(deliveryId: string) {
    Object.assign(this.deliveries.get(deliveryId)!, { processedAt: NOW, payload: null });
  }
  async markFailed(deliveryId: string) {
    this.deliveries.get(deliveryId)!.failedAttempts += 1;
  }
  async pending(receivedBefore: Date, maxAttempts: number) {
    return [...this.deliveries]
      .filter(
        ([, d]) =>
          d.processedAt === null &&
          d.payload !== null &&
          d.receivedAt < receivedBefore &&
          d.failedAttempts < maxAttempts,
      )
      .map(([deliveryId, d]) => ({ deliveryId, payload: d.payload! }));
  }
  async prune(receivedBefore: Date) {
    for (const [id, d] of this.deliveries)
      if (d.receivedAt < receivedBefore) this.deliveries.delete(id);
  }
}

let store: FakeStore;
const apply = vi.fn();
const deps = () => ({ store, apply, now: () => NOW });

beforeEach(() => {
  store = new FakeStore();
  apply.mockReset().mockResolvedValue(undefined);
});

describe("recordDelivery", () => {
  it("stores a new delivery once, and says so for a redelivery", async () => {
    await expect(recordDelivery("d1", EVENT, store)).resolves.toBe("inserted");
    await expect(recordDelivery("d1", EVENT, store)).resolves.toBe("duplicate");
    expect(store.deliveries.size).toBe(1);
  });

  it("stores an event of no use as already processed, with nothing in it", async () => {
    await recordDelivery("d1", null, store);
    expect(store.deliveries.get("d1")).toMatchObject({ payload: null, processedAt: NOW });
  });
});

describe("processDelivery", () => {
  it("applies the event, then forgets its fields", async () => {
    await recordDelivery("d1", EVENT, store);
    await processDelivery("d1", EVENT, deps());
    expect(apply).toHaveBeenCalledWith(EVENT);
    expect(store.deliveries.get("d1")).toMatchObject({ payload: null, processedAt: NOW });
  });

  it("keeps a failed event for the sweep, counting the attempt, and does not throw", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    apply.mockRejectedValue(new Error("db down"));
    await recordDelivery("d1", EVENT, store);
    await expect(processDelivery("d1", EVENT, deps())).resolves.toBeUndefined();
    expect(store.deliveries.get("d1")).toMatchObject({
      payload: EVENT,
      processedAt: null,
      failedAttempts: 1,
    });
  });
});

describe("sweepPreviews", () => {
  it("retries an event whose processing failed, once it is a minute old", async () => {
    store.deliveries.set("old", {
      payload: EVENT,
      receivedAt: new Date(NOW.getTime() - 2 * 60_000),
      processedAt: null,
      failedAttempts: 1,
    });
    store.deliveries.set("fresh", {
      payload: EVENT,
      receivedAt: new Date(NOW.getTime() - 10_000),
      processedAt: null,
      failedAttempts: 0,
    });
    await sweepPreviews(deps());
    expect(apply).toHaveBeenCalledTimes(1);
    expect(store.deliveries.get("old")?.processedAt).toEqual(NOW);
    expect(store.deliveries.get("fresh")?.processedAt).toBeNull();
  });

  it("gives up on an event after a few attempts", async () => {
    store.deliveries.set("d1", {
      payload: EVENT,
      receivedAt: new Date(NOW.getTime() - 60 * 60_000),
      processedAt: null,
      failedAttempts: MAX_DELIVERY_ATTEMPTS,
    });
    await sweepPreviews(deps());
    expect(apply).not.toHaveBeenCalled();
  });

  it("deletes deliveries older than 7 days", async () => {
    const day = 24 * 60 * 60_000;
    store.deliveries.set("week-old", {
      payload: null,
      receivedAt: new Date(NOW.getTime() - 7 * day - 1),
      processedAt: NOW,
      failedAttempts: 0,
    });
    store.deliveries.set("recent", {
      payload: null,
      receivedAt: new Date(NOW.getTime() - 6 * day),
      processedAt: NOW,
      failedAttempts: 0,
    });
    await sweepPreviews(deps());
    expect([...store.deliveries.keys()]).toEqual(["recent"]);
  });

  it("keeps sweeping when one retry fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    for (const id of ["a", "b"]) {
      store.deliveries.set(id, {
        payload: EVENT,
        receivedAt: new Date(NOW.getTime() - 2 * 60_000),
        processedAt: null,
        failedAttempts: 0,
      });
    }
    apply.mockRejectedValueOnce(new Error("db down"));
    await sweepPreviews(deps());
    expect(store.deliveries.get("a")?.failedAttempts).toBe(1);
    expect(store.deliveries.get("b")?.processedAt).toEqual(NOW);
  });
});
