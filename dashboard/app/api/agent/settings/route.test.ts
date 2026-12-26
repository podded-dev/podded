import { beforeEach, describe, expect, it, vi } from "vitest";

import { settingsResponseSchema } from "@/lib/contracts";

const order: string[] = [];
const connection = vi.fn();
vi.mock("next/server", () => ({ connection: () => connection() }));

const verifyAgentKey = vi.fn();
vi.mock("@/lib/server/agent-auth", () => ({
  verifyAgentKey: (request: Request) => verifyAgentKey(request),
}));

const getLatestSettings = vi.fn();
vi.mock("@/lib/server/agent-settings", () => ({
  getLatestSettings: (id: string) => getLatestSettings(id),
}));

import * as route from "./route";
import { GET } from "./route";

const INSTALLATION = "2d8ce4b6-5d9a-4f9e-8f4e-7c3b2a9d1e33";
const ORG = "0b6ac2f4-3b7e-4d7c-8d2c-5a1f0e7b9c11";
const KEY = "agk_" + "K".repeat(43);
const SETTINGS = {
  models: {
    chat: [{ alias: "chat", ollama: "qwen2.5:1.5b" }],
    embedding: { alias: "embed", ollama: "nomic-embed-text" },
  },
  groups: [{ alias: "staff", models: ["chat"] }],
};

const get = (query = "") =>
  GET(
    new Request(`https://dashboard.test/api/agent/settings${query}`, {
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
  getLatestSettings.mockReset();
  verifyAgentKey.mockImplementation(async () => {
    order.push("verifyAgentKey");
    return { installationId: INSTALLATION, orgId: ORG };
  });
  getLatestSettings.mockResolvedValue({ version: 4, settings: SETTINGS });
  for (const spy of logSpies) spy.mockReset().mockImplementation(() => {});
});

describe("200: a newer version exists", () => {
  it("sends the newest version and its settings, as the contract says", async () => {
    const response = await get("?known_version=3");
    expect(response.status).toBe(200);
    expect(settingsResponseSchema.parse(await response.json())).toEqual({
      version: 4,
      settings: SETTINGS,
    });
    expect(response.headers.get("content-type")).toContain("application/json");
  });

  it.each([
    ["no known_version", ""],
    ["known_version=0", "?known_version=0"],
    ["a lower version", "?known_version=3"],
    ["a version that is ahead of the dashboard", "?known_version=9"],
  ])("with %s", async (_name, query) => {
    expect((await get(query)).status).toBe(200);
  });
});

describe("304: the agent already has the newest version", () => {
  it("answers 304 with no body when known_version equals it", async () => {
    const response = await get("?known_version=4");
    expect(response.status).toBe(304);
    expect(await response.text()).toBe("");
  });
});

describe("204: nothing saved yet", () => {
  it("answers 204 with no body", async () => {
    getLatestSettings.mockResolvedValue(null);
    const response = await get();
    expect(response.status).toBe(204);
    expect(await response.text()).toBe("");
  });

  it("answers 204 whatever known_version the agent claims", async () => {
    getLatestSettings.mockResolvedValue(null);
    expect((await get("?known_version=7")).status).toBe(204);
  });
});

describe("401 and 429: the key decides first", () => {
  it("hands back the 401 for a bad or revoked key, and reads nothing", async () => {
    verifyAgentKey.mockResolvedValue(new Response(null, { status: 401 }));
    const response = await get("?known_version=3");
    expect(response.status).toBe(401);
    expect(await response.text()).toBe("");
    expect(getLatestSettings).not.toHaveBeenCalled();
  });

  it("answers 401 before it looks at the query: a bad key learns nothing about it", async () => {
    verifyAgentKey.mockResolvedValue(new Response(null, { status: 401 }));
    expect((await get("?known_version=abc")).status).toBe(401);
  });

  it("hands back the 429 of the rate limiter, with its Retry-After", async () => {
    verifyAgentKey.mockResolvedValue(
      new Response(null, { status: 429, headers: { "Retry-After": "12" } }),
    );
    const response = await get();
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("12");
  });

  it("reads the settings of the installation of the key, never of one the request names", async () => {
    await get("?known_version=3");
    expect(getLatestSettings).toHaveBeenCalledWith(INSTALLATION);
  });
});

describe("400: the contract's query schema decides", () => {
  it.each([
    ["not a number", "?known_version=abc"],
    ["negative", "?known_version=-1"],
    ["a decimal", "?known_version=1.5"],
    ["empty", "?known_version="],
    ["with spaces", "?known_version=%201"],
    ["in exponent form", "?known_version=1e3"],
    ["given twice", "?known_version=1&known_version=2"],
    ["an unknown parameter", "?known_version=1&installation_id=other"],
    ["a parameter that only looks right", "?known_versions=1"],
  ])("%s", async (_name, query) => {
    const response = await get(query);
    expect(response.status).toBe(400);
    expect(getLatestSettings).not.toHaveBeenCalled();
  });

  it("names the field and never echoes the value", async () => {
    const response = await get("?known_version=secret-value-123");
    const json = await response.json();
    expect(json.error).toBe("invalid_request");
    expect(json.issues).toEqual(
      expect.arrayContaining([expect.objectContaining({ path: "known_version" })]),
    );
    expect(JSON.stringify(json)).not.toContain("secret-value-123");
  });
});

describe("Cache-Control: no-store on every answer", () => {
  it.each([
    ["200", async () => get("?known_version=3")],
    ["304", async () => get("?known_version=4")],
    ["204", async () => (getLatestSettings.mockResolvedValue(null), get())],
    ["400", async () => get("?known_version=x")],
    [
      "401",
      async () => (verifyAgentKey.mockResolvedValue(new Response(null, { status: 401 })), get()),
    ],
    [
      "429",
      async () => (verifyAgentKey.mockResolvedValue(new Response(null, { status: 429 })), get()),
    ],
    ["500", async () => (getLatestSettings.mockRejectedValue(new Error("db down")), get())],
  ])("%s", async (_status, request) => {
    const response = await request();
    expect(response.headers.get("cache-control")).toBe("no-store");
  });
});

describe("500: our own failures", () => {
  it("answers 500 with no details when the read fails, never 204 or 401", async () => {
    getLatestSettings.mockRejectedValue(new Error("Could not read the settings."));
    const response = await get();
    expect(response.status).toBe(500);
    expect(await response.text()).toBe("");
  });

  it("answers 500 when the key check itself fails", async () => {
    verifyAgentKey.mockRejectedValue(new Error("Could not check the agent key."));
    expect((await get()).status).toBe(500);
  });

  it("logs the failure with every key removed", async () => {
    getLatestSettings.mockRejectedValue(new Error(`failed for ${KEY}`));
    await get();
    expect(logged()).toContain("settings failed");
    expect(logged()).not.toContain("K".repeat(43));
  });

  it("logs nothing on a normal poll", async () => {
    await get("?known_version=3");
    await get("?known_version=4");
    expect(logged()).toBe("");
  });
});

describe("prerendering", () => {
  it("opts out of prerendering first, before the key is looked at", async () => {
    await get("?known_version=3");
    expect(order).toEqual(["connection", "verifyAgentKey"]);
  });

  it("lets Next's own bail-out signal through: it is not our failure, so no 500 and no log", async () => {
    const bailOut = new Error("needs to bail out of prerendering");
    connection.mockRejectedValue(bailOut);
    await expect(get()).rejects.toBe(bailOut);
    expect(verifyAgentKey).not.toHaveBeenCalled();
    expect(logged()).toBe("");
  });
});

describe("the route module", () => {
  it("handles GET only (anything else is answered 405 by Next)", () => {
    expect(Object.keys(route).sort()).toEqual(["GET"]);
  });
});
