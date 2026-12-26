import { beforeEach, describe, expect, it, vi } from "vitest";

import { readJsonFixture } from "@/lib/render/golden.test-helper";

const openConnectLink = vi.fn();
const connectTokens = vi.fn();
vi.mock("@/lib/server/mcp-connect", async () => {
  // The real error type, so the routes tell a refusal from our failure as they do in production.
  class McpConnectError extends Error {
    constructor(readonly code: string) {
      super(`shown: ${code}`);
    }
  }
  return {
    McpConnectError,
    openConnectLink: (token: string) => openConnectLink(token),
    connectTokens: (input: unknown) => connectTokens(input),
  };
});

import { McpConnectError } from "@/lib/server/mcp-connect";

import { POST as open } from "./open/route";
import { POST as save } from "./save/route";

const TOKEN = "mcl_" + "A".repeat(43);
const PLAIN_KEY = "lin_api_0123456789abcdef0123456789abcdef";
const SEALED = (
  readJsonFixture("api/secrets-response.json") as {
    secrets: { fingerprint: string; ciphertext: string }[];
  }
).secrets[0];
const sealed = {
  server: "linear",
  version: 1,
  fingerprint: SEALED.fingerprint,
  ciphertext: SEALED.ciphertext,
};
const OPENED = {
  installation_id: "0b8f6a3e-2c1d-4f7a-9e55-3d2a1c4b6e70",
  installation_name: "Server 1",
  pod_id: "alice-backend",
  expires_at: "2026-12-24T10:00:00+00:00",
  machine_key: {
    recipient: "age17skzq8ksmgm688agygthln8657rsne7m3cn8dau4gmnaxy4ytuzq6mvg9a",
    fingerprint: SEALED.fingerprint,
  },
  servers: [],
};

let nextIp = 0;
/** A fresh client address per test, so the rate limiter's counts do not leak between tests. */
const freshIp = () => `10.2.${Math.floor(nextIp / 250)}.${(nextIp++ % 250) + 1}`;
const request = (path: string, payload: unknown, ip = freshIp()) =>
  new Request(`https://dashboard.test/api/connect/${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": ip },
    body: typeof payload === "string" ? payload : JSON.stringify(payload),
  });

const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
const logged = () =>
  errorSpy.mock.calls
    .flat()
    .map((arg) => (arg instanceof Error ? arg.message : JSON.stringify(arg)))
    .join(" ");

beforeEach(() => {
  openConnectLink.mockReset().mockResolvedValue(OPENED);
  connectTokens.mockReset().mockResolvedValue(undefined);
  errorSpy.mockClear();
});

describe("POST /api/connect/open", () => {
  it("answers what the link is for, to whoever holds it, and nothing may keep the answer", async () => {
    const response = await open(request("open", { token: TOKEN }));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual(OPENED);
    expect(openConnectLink).toHaveBeenCalledWith(TOKEN);
  });

  it("answers 404 for a link that is unknown, used or expired, without saying which", async () => {
    openConnectLink.mockResolvedValue(null);
    const response = await open(request("open", { token: TOKEN }));
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "link_invalid" });
  });

  it("refuses what is not a link before anything is looked up", async () => {
    for (const body of [
      { token: "enr_" + "A".repeat(43) },
      { token: TOKEN, pod: "x" },
      "not json",
    ]) {
      expect((await open(request("open", body))).status).toBe(400);
    }
    expect(openConnectLink).not.toHaveBeenCalled();
  });

  it("answers 500 for our failure, and never logs the link", async () => {
    openConnectLink.mockRejectedValue(new Error(`could not read ${TOKEN}`));
    const response = await open(request("open", { token: TOKEN }));
    expect(response.status).toBe(500);
    expect(logged()).not.toContain(TOKEN);
  });

  it("limits how often one address may try links", async () => {
    const ip = freshIp();
    let last = 200;
    for (let i = 0; i < 40 && last !== 429; i++) {
      last = (await open(request("open", { token: TOKEN }, ip))).status;
    }
    expect(last).toBe(429);
    expect((await open(request("open", { token: TOKEN }))).status).toBe(200);
  });
});

describe("POST /api/connect/save", () => {
  it("stores what the browser sealed and says so", async () => {
    const response = await save(request("save", { token: TOKEN, tokens: [sealed] }));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ status: "saved" });
    expect(connectTokens).toHaveBeenCalledWith({ token: TOKEN, tokens: [sealed] });
  });

  it("refuses a plain key in any field, and echoes nothing of it", async () => {
    for (const body of [
      { token: TOKEN, tokens: [{ ...sealed, value: PLAIN_KEY }] },
      { token: TOKEN, tokens: [{ ...sealed, ciphertext: PLAIN_KEY }] },
      { token: TOKEN, tokens: [sealed], key: PLAIN_KEY },
    ]) {
      const response = await save(request("save", body));
      expect(response.status).toBe(400);
      expect(await response.text()).not.toContain(PLAIN_KEY);
    }
    expect(connectTokens).not.toHaveBeenCalled();
    expect(logged()).not.toContain(PLAIN_KEY);
  });

  it("answers 404 for a link that no longer works", async () => {
    connectTokens.mockRejectedValue(new McpConnectError("link_invalid"));
    const response = await save(request("save", { token: TOKEN, tokens: [sealed] }));
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({
      error: "link_invalid",
      message: "shown: link_invalid",
    });
  });

  it.each(["changed", "key_changed", "key_pending", "not_in_role"])(
    "answers 409 with what to do for %s: the link still works",
    async (code) => {
      connectTokens.mockRejectedValue(new McpConnectError(code as never));
      const response = await save(request("save", { token: TOKEN, tokens: [sealed] }));
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({ error: code, message: `shown: ${code}` });
    },
  );

  it("answers 500 for our failure, and never logs the link", async () => {
    connectTokens.mockRejectedValue(new Error(`could not save for ${TOKEN}`));
    const response = await save(request("save", { token: TOKEN, tokens: [sealed] }));
    expect(response.status).toBe(500);
    expect(logged()).not.toContain(TOKEN);
  });

  it("refuses a body far larger than twenty sealed keys", async () => {
    const response = await save(request("save", "x".repeat(600_000)));
    expect(response.status).toBe(413);
  });
});
