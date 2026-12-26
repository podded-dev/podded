import { beforeEach, describe, expect, it, vi } from "vitest";

import { secretsResponseSchema } from "@/lib/contracts";
import { readJsonFixture } from "@/lib/render/golden.test-helper";

const order: string[] = [];
const connection = vi.fn();
vi.mock("next/server", () => ({ connection: () => connection() }));

const verifyAgentKey = vi.fn();
vi.mock("@/lib/server/agent-auth", () => ({
  verifyAgentKey: (request: Request) => verifyAgentKey(request),
}));

const getAgentSecrets = vi.fn();
vi.mock("@/lib/server/agent-secrets", () => ({
  getAgentSecrets: (id: string) => getAgentSecrets(id),
}));

import * as route from "./route";
import { GET } from "./route";

const INSTALLATION = "0b8f6a3e-2c1d-4f7a-9e55-3d2a1c4b6e70";
const ORG = "0b6ac2f4-3b7e-4d7c-8d2c-5a1f0e7b9c11";
const KEY = "agk_" + "K".repeat(43);
const SECRETS = readJsonFixture("api/secrets-response.json");
const EMPTY = readJsonFixture("api/secrets-response-empty.json");

const get = () =>
  GET(
    new Request("https://dashboard.test/api/agent/secrets", {
      headers: { authorization: `Bearer ${KEY}` },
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
  getAgentSecrets.mockReset().mockResolvedValue(SECRETS);
  for (const spy of logSpies) spy.mockReset().mockImplementation(() => {});
});

describe("200: the sealed secrets", () => {
  it("sends them as the contract fixture says", async () => {
    const response = await get();
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toEqual(SECRETS);
    expect(secretsResponseSchema.safeParse(body).success).toBe(true);
  });

  it("sends an empty list as a 200: only that takes a key off the machine", async () => {
    getAgentSecrets.mockResolvedValue(EMPTY);
    const response = await get();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(EMPTY);
  });

  it("answers for the installation of the key", async () => {
    await get();
    expect(getAgentSecrets).toHaveBeenCalledWith(INSTALLATION);
  });
});

describe("401 and 429: the key decides first", () => {
  it("hands back the 401, and reads nothing", async () => {
    verifyAgentKey.mockResolvedValue(new Response(null, { status: 401 }));
    const response = await get();
    expect(response.status).toBe(401);
    expect(getAgentSecrets).not.toHaveBeenCalled();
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
  it("answers 500, never an empty list, which would take the key off the gateway", async () => {
    getAgentSecrets.mockRejectedValue(new Error(`db down for ${KEY}`));
    const response = await get();
    expect(response.status).toBe(500);
    expect(await response.text()).toBe("");
    expect(logged()).not.toContain(KEY);
  });
});

describe("the route itself", () => {
  it.each([
    ["200", async () => get()],
    ["500", async () => (getAgentSecrets.mockRejectedValue(new Error("x")), get())],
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
