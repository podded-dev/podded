import { createHmac } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import opened from "@/test/github/pull_request.opened.json";

const afterCallbacks: (() => Promise<void>)[] = [];
vi.mock("next/server", () => ({
  after: (callback: () => Promise<void>) => void afterCallbacks.push(callback),
}));

const recordDelivery = vi.fn();
const processDelivery = vi.fn();
vi.mock("@/lib/server/github-deliveries", () => ({
  recordDelivery: (...args: unknown[]) => recordDelivery(...args),
  processDelivery: (...args: unknown[]) => processDelivery(...args),
}));

import * as route from "./route";
import { POST } from "./route";

const SECRET = "whsec-test-0123456789";
const DELIVERY = "72d3162e-cc78-11e3-81ab-4c9367dc0958";
const BODY = JSON.stringify(opened);
const sign = (body: string, secret = SECRET) =>
  `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;

function post(body = BODY, headers: Record<string, string | null> = {}): Promise<Response> {
  const all: Record<string, string | null> = {
    "content-type": "application/json",
    "x-github-event": "pull_request",
    "x-github-delivery": DELIVERY,
    "x-hub-signature-256": sign(body),
    ...headers,
  };
  const sent = Object.fromEntries(Object.entries(all).filter(([, v]) => v !== null)) as Record<
    string,
    string
  >;
  return POST(
    new Request("https://dashboard.test/api/github/webhook", {
      method: "POST",
      body,
      headers: sent,
    }),
  );
}

beforeEach(() => {
  vi.stubEnv("GITHUB_WEBHOOK_SECRET", SECRET);
  afterCallbacks.length = 0;
  recordDelivery.mockReset().mockResolvedValue("inserted");
  processDelivery.mockReset().mockResolvedValue(undefined);
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.unstubAllEnvs());

describe("a signed delivery", () => {
  it("is stored with the extracted fields only, answered 202, then processed", async () => {
    const response = await post();
    expect(response.status).toBe(202);
    expect(recordDelivery).toHaveBeenCalledTimes(1);
    const [delivery, event] = recordDelivery.mock.calls[0];
    expect(delivery).toBe(DELIVERY);
    expect(event).toMatchObject({ kind: "pull_request", number: 42 });
    expect(JSON.stringify(event)).not.toContain("SECRET");

    // Processing waits for the answer.
    expect(processDelivery).not.toHaveBeenCalled();
    expect(afterCallbacks).toHaveLength(1);
    await afterCallbacks[0]();
    expect(processDelivery).toHaveBeenCalledWith(DELIVERY, event);
  });

  it("is stored as nothing to do when the event is of no use (a bot, a ping)", async () => {
    const response = await post(JSON.stringify({ zen: "Keep it logically awesome." }), {
      "x-github-event": "ping",
      "x-hub-signature-256": sign(JSON.stringify({ zen: "Keep it logically awesome." })),
    });
    expect(response.status).toBe(202);
    expect(recordDelivery).toHaveBeenCalledWith(DELIVERY, null);
    expect(afterCallbacks).toHaveLength(0);
  });
});

describe("a redelivery", () => {
  it("does nothing: 200, not processed again", async () => {
    recordDelivery.mockResolvedValue("duplicate");
    const response = await post();
    expect(response.status).toBe(200);
    expect(afterCallbacks).toHaveLength(0);
    expect(processDelivery).not.toHaveBeenCalled();
  });
});

describe("a bad signature stores nothing", () => {
  it.each([
    ["signed with another secret", { "x-hub-signature-256": sign(BODY, "other") }],
    ["not signed", { "x-hub-signature-256": null }],
    ["signed for another body", { "x-hub-signature-256": sign(BODY + " ") }],
  ])("%s: 401", async (_name, headers) => {
    const response = await post(BODY, headers);
    expect(response.status).toBe(401);
    expect(recordDelivery).not.toHaveBeenCalled();
    expect(afterCallbacks).toHaveLength(0);
  });
});

describe("what is refused before anything is stored", () => {
  it("a body over 1 MiB: 413", async () => {
    const big = JSON.stringify({ pad: "x".repeat(1024 * 1024) });
    const response = await post(big, { "x-hub-signature-256": sign(big) });
    expect(response.status).toBe(413);
    expect(recordDelivery).not.toHaveBeenCalled();
  });

  it("a signed body without a delivery id: 400", async () => {
    const response = await post(BODY, { "x-github-delivery": null });
    expect(response.status).toBe(400);
    expect(recordDelivery).not.toHaveBeenCalled();
  });

  it("a signed body that is not JSON: 400", async () => {
    const response = await post("not json", { "x-hub-signature-256": sign("not json") });
    expect(response.status).toBe(400);
    expect(recordDelivery).not.toHaveBeenCalled();
  });

  it("anything, when no webhook secret is configured: 503", async () => {
    vi.stubEnv("GITHUB_WEBHOOK_SECRET", "");
    const response = await post();
    expect(response.status).toBe(503);
    expect(recordDelivery).not.toHaveBeenCalled();
  });
});

describe("our failure", () => {
  it("answers 500 when the delivery cannot be stored, so GitHub shows it to redeliver", async () => {
    recordDelivery.mockRejectedValue(new Error("db down"));
    const response = await post();
    expect(response.status).toBe(500);
    expect(afterCallbacks).toHaveLength(0);
  });
});

it("only answers POST", () => {
  expect(Object.keys(route).sort()).toEqual(["POST"]);
});
