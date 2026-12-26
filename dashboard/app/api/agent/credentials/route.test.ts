import { beforeEach, describe, expect, it, vi } from "vitest";

import { credentialsResponseSchema } from "@/lib/contracts";

const order: string[] = [];
const connection = vi.fn();
vi.mock("next/server", () => ({ connection: () => connection() }));

const verifyAgentKey = vi.fn();
vi.mock("@/lib/server/agent-auth", () => ({
  verifyAgentKey: (request: Request) => verifyAgentKey(request),
}));

const getAgentCredentials = vi.fn();
vi.mock("@/lib/server/agent-credentials", () => ({
  getAgentCredentials: (id: string) => getAgentCredentials(id),
}));

import * as route from "./route";
import { GET } from "./route";

const INSTALLATION = "2d8ce4b6-5d9a-4f9e-8f4e-7c3b2a9d1e33";
const ORG = "0b6ac2f4-3b7e-4d7c-8d2c-5a1f0e7b9c11";
const KEY = "agk_" + "K".repeat(43);
const CREDENTIALS = { gateway_provider_key: "tok-0123456789abcdef" };

const get = (query = "") =>
  GET(
    new Request(`https://dashboard.test/api/agent/credentials${query}`, {
      headers: { authorization: `Bearer ${KEY}` },
    }),
  );

const logSpies = [
  vi.spyOn(console, "error"),
  vi.spyOn(console, "log"),
  vi.spyOn(console, "warn"),
  vi.spyOn(console, "info"),
];
const logged = () =>
  logSpies
    .flatMap((spy) => spy.mock.calls.flat())
    .map((arg) => (arg instanceof Error ? arg.message : JSON.stringify(arg)))
    .join(" ");

beforeEach(() => {
  order.length = 0;
  connection.mockReset();
  connection.mockImplementation(async () => void order.push("connection"));
  verifyAgentKey.mockReset();
  getAgentCredentials.mockReset();
  verifyAgentKey.mockImplementation(async () => {
    order.push("verifyAgentKey");
    return { installationId: INSTALLATION, orgId: ORG };
  });
  getAgentCredentials.mockResolvedValue(CREDENTIALS);
  for (const spy of logSpies) spy.mockReset().mockImplementation(() => {});
});

describe("200: this installation has a secret to collect", () => {
  it("sends the provider key, as the contract says", async () => {
    const response = await get();
    expect(response.status).toBe(200);
    expect(credentialsResponseSchema.parse(await response.json())).toEqual(CREDENTIALS);
    expect(response.headers.get("content-type")).toContain("application/json");
  });

  it("answers for the installation of the key, never for one the request names", async () => {
    await get("?installation_id=someone-else");
    expect(getAgentCredentials).toHaveBeenCalledWith(INSTALLATION);
  });
});

describe("204: nothing to collect", () => {
  it("answers 204 with no body", async () => {
    getAgentCredentials.mockResolvedValue(null);
    const response = await get();
    expect(response.status).toBe(204);
    expect(await response.text()).toBe("");
  });
});

describe("401 and 429: the key decides first", () => {
  it("hands back the 401 for a bad or revoked key, and reads no secret at all", async () => {
    verifyAgentKey.mockResolvedValue(new Response(null, { status: 401 }));
    const response = await get();
    expect(response.status).toBe(401);
    expect(await response.text()).toBe("");
    expect(getAgentCredentials).not.toHaveBeenCalled();
  });

  it("hands back the 429 of the rate limiter, with its Retry-After", async () => {
    verifyAgentKey.mockResolvedValue(
      new Response(null, { status: 429, headers: { "Retry-After": "12" } }),
    );
    const response = await get();
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("12");
  });
});

describe("500: our failure", () => {
  it("answers 500, never 204, when the secret cannot be read or opened", async () => {
    getAgentCredentials.mockRejectedValue(new Error("db down"));
    const response = await get();
    expect(response.status).toBe(500);
    expect(await response.text()).toBe("");
  });

  it("logs nothing that could carry a key, the agent's or the client's", async () => {
    getAgentCredentials.mockRejectedValue(
      new Error(`the key ${KEY} and ${CREDENTIALS.gateway_provider_key} failed`),
    );
    await get();
    expect(logged()).not.toContain(KEY);
    expect(logged()).not.toContain(CREDENTIALS.gateway_provider_key);
  });
});

describe("Cache-Control: no-store on every answer", () => {
  it.each([
    ["200", async () => get()],
    ["204", async () => (getAgentCredentials.mockResolvedValue(null), get())],
    [
      "401",
      async () => (verifyAgentKey.mockResolvedValue(new Response(null, { status: 401 })), get()),
    ],
    [
      "429",
      async () => (verifyAgentKey.mockResolvedValue(new Response(null, { status: 429 })), get()),
    ],
    ["500", async () => (getAgentCredentials.mockRejectedValue(new Error("db down")), get())],
  ])("%s", async (_name, call) => {
    expect((await call()).headers.get("Cache-Control")).toBe("no-store");
  });
});

describe("the route itself", () => {
  it("opts out of prerendering before anything else", async () => {
    await get();
    expect(order[0]).toBe("connection");
  });

  it("only answers GET: a machine never writes here", () => {
    expect(Object.keys(route).sort()).toEqual(["GET"]);
  });
});
