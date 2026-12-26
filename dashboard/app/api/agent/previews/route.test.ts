import { beforeEach, describe, expect, it, vi } from "vitest";

import { previewsResponseSchema } from "@/lib/contracts";
import { readJsonFixture } from "@/lib/render/golden.test-helper";

const order: string[] = [];
const connection = vi.fn();
vi.mock("next/server", () => ({ connection: () => connection() }));

const verifyAgentKey = vi.fn();
vi.mock("@/lib/server/agent-auth", () => ({
  verifyAgentKey: (request: Request) => verifyAgentKey(request),
}));

const getWantedPreviews = vi.fn();
vi.mock("@/lib/server/agent-previews", () => ({
  getWantedPreviews: (id: string) => getWantedPreviews(id),
}));

import * as route from "./route";
import { GET } from "./route";

const INSTALLATION = "2d8ce4b6-5d9a-4f9e-8f4e-7c3b2a9d1e33";
const ORG = "0b6ac2f4-3b7e-4d7c-8d2c-5a1f0e7b9c11";
const KEY = "agk_" + "K".repeat(43);
const PREVIEWS = readJsonFixture("api/previews-response.json");
const EMPTY = readJsonFixture("api/previews-response-empty.json");

const get = (headers: Record<string, string> = {}) =>
  GET(
    new Request("https://dashboard.test/api/agent/previews", {
      headers: { authorization: `Bearer ${KEY}`, ...headers },
    }),
  );

const logSpies = [vi.spyOn(console, "error"), vi.spyOn(console, "log")];
const logged = () =>
  logSpies
    .flatMap((spy) => spy.mock.calls.flat())
    .map(String)
    .join(" ");

beforeEach(() => {
  order.length = 0;
  connection.mockReset().mockImplementation(async () => void order.push("connection"));
  verifyAgentKey.mockReset().mockImplementation(async () => {
    order.push("verifyAgentKey");
    return { installationId: INSTALLATION, orgId: ORG };
  });
  getWantedPreviews.mockReset().mockResolvedValue(PREVIEWS);
  for (const spy of logSpies) spy.mockReset().mockImplementation(() => {});
});

describe("200: the wanted previews", () => {
  it("sends them as the contract fixture says, with an ETag", async () => {
    const response = await get();
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toEqual(PREVIEWS);
    expect(previewsResponseSchema.safeParse(body).success).toBe(true);
    expect(response.headers.get("etag")).toMatch(/^"[0-9a-f]{32}"$/);
  });

  it("sends an empty list as a 200: only that removes the running previews", async () => {
    getWantedPreviews.mockResolvedValue(EMPTY);
    const response = await get();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ previews: [] });
  });

  it("answers for the installation of the key", async () => {
    await get();
    expect(getWantedPreviews).toHaveBeenCalledWith(INSTALLATION);
  });

  it("gives another ETag when the list changes", async () => {
    const first = (await get()).headers.get("etag");
    getWantedPreviews.mockResolvedValue(EMPTY);
    expect((await get()).headers.get("etag")).not.toBe(first);
  });
});

describe("304: nothing changed", () => {
  it("answers 304 with no body when If-None-Match is the current ETag", async () => {
    const etag = (await get()).headers.get("etag")!;
    const response = await get({ "if-none-match": etag });
    expect(response.status).toBe(304);
    expect(await response.text()).toBe("");
    expect(response.headers.get("etag")).toBe(etag);
  });

  it("answers 200 for an old ETag", async () => {
    const response = await get({ "if-none-match": '"0123456789abcdef0123456789abcdef"' });
    expect(response.status).toBe(200);
  });
});

describe("401 and 429: the key decides first", () => {
  it("hands back the 401, and reads nothing", async () => {
    verifyAgentKey.mockResolvedValue(new Response(null, { status: 401 }));
    const response = await get();
    expect(response.status).toBe(401);
    expect(getWantedPreviews).not.toHaveBeenCalled();
  });

  it("hands back the 429 with its Retry-After", async () => {
    verifyAgentKey.mockResolvedValue(
      new Response(null, { status: 429, headers: { "Retry-After": "12" } }),
    );
    const response = await get();
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("12");
  });
});

describe("500: our failure", () => {
  it("answers 500, never an empty list, which would remove every running preview", async () => {
    getWantedPreviews.mockRejectedValue(new Error(`db down for ${KEY}`));
    const response = await get();
    expect(response.status).toBe(500);
    expect(await response.text()).toBe("");
    expect(logged()).not.toContain(KEY);
  });
});

describe("the route itself", () => {
  it.each([
    ["200", async () => get()],
    ["500", async () => (getWantedPreviews.mockRejectedValue(new Error("x")), get())],
  ])("sends no-store on %s", async (_name, call) => {
    expect((await call()).headers.get("Cache-Control")).toBe("no-store");
  });

  it("opts out of prerendering before anything else", async () => {
    await get();
    expect(order[0]).toBe("connection");
  });

  it("only answers GET", () => {
    expect(Object.keys(route).sort()).toEqual(["GET"]);
  });
});
