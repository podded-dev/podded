import { beforeEach, describe, expect, it, vi } from "vitest";

import { enrollResponseSchema } from "@/lib/contracts";

const enrollAgent = vi.fn();
vi.mock("@/lib/server/enrollment", () => ({ enrollAgent: (input: unknown) => enrollAgent(input) }));

import * as route from "./route";
import { POST } from "./route";

const INSTALLATION = "2d8ce4b6-5d9a-4f9e-8f4e-7c3b2a9d1e33";
const TOKEN = "enr_" + "A".repeat(43);
const AGENT_KEY = "agk_" + "B".repeat(43);

let nextIp = 0;
/** A fresh client address per test, so the rate limiter's counts do not leak between tests. */
const freshIp = () => `10.1.${Math.floor(nextIp / 250)}.${(nextIp++ % 250) + 1}`;

const body = (overrides: Record<string, unknown> = {}) => ({
  token: TOKEN,
  agent_version: "0.3.1",
  chart_version: "1.2.0",
  ...overrides,
});

function post(payload: unknown, { ip = freshIp(), headers = {} as Record<string, string> } = {}) {
  return POST(
    new Request("https://dashboard.test/api/agent/enroll", {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": ip, ...headers },
      body: typeof payload === "string" ? payload : JSON.stringify(payload),
    }),
  );
}

/** A request with exactly these headers and body (a string, or a stream for chunked uploads). */
function raw(headers: Record<string, string>, requestBody: BodyInit) {
  return POST(
    new Request("https://dashboard.test/api/agent/enroll", {
      method: "POST",
      headers,
      body: requestBody,
      // @ts-expect-error Node needs this for a streamed request body
      duplex: "half",
    }),
  );
}

const errorSpy = vi.spyOn(console, "error");
const logSpies = [
  errorSpy,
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
  enrollAgent.mockReset();
  enrollAgent.mockResolvedValue({ installationId: INSTALLATION, agentKey: AGENT_KEY });
  for (const spy of logSpies) spy.mockReset().mockImplementation(() => {});
});

describe("POST /api/agent/enroll: success", () => {
  it("answers 200 with the installation id and the agent key, as the contract says", async () => {
    const response = await post(body());
    expect(response.status).toBe(200);
    const json = await response.json();
    expect(enrollResponseSchema.parse(json)).toEqual({
      installation_id: INSTALLATION,
      agent_key: AGENT_KEY,
    });
  });

  it("is never cached: the response carries a key that is shown once", async () => {
    const response = await post(body());
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("content-type")).toContain("application/json");
  });

  it("passes the token and the reported versions on", async () => {
    await post(body());
    expect(enrollAgent).toHaveBeenCalledWith({
      token: TOKEN,
      agentVersion: "0.3.1",
      chartVersion: "1.2.0",
    });
  });

  it("logs nothing at all", async () => {
    await post(body());
    expect(logged()).toBe("");
  });
});

describe("POST /api/agent/enroll: 401", () => {
  it("answers 401 with no body when the token is unknown, expired, used or revoked", async () => {
    enrollAgent.mockResolvedValue(null);
    const response = await post(body());
    expect(response.status).toBe(401);
    expect(await response.text()).toBe("");
  });

  it("answers a replayed token the same way as an unknown one", async () => {
    enrollAgent.mockResolvedValueOnce({ installationId: INSTALLATION, agentKey: AGENT_KEY });
    enrollAgent.mockResolvedValueOnce(null);
    expect((await post(body())).status).toBe(200);
    const replay = await post(body());
    expect(replay.status).toBe(401);
    expect(await replay.text()).toBe("");
  });

  it("logs nothing, and not the token", async () => {
    enrollAgent.mockResolvedValue(null);
    await post(body());
    expect(logged()).not.toContain(TOKEN);
    expect(logged()).toBe("");
  });
});

describe("POST /api/agent/enroll: 400 (the contract schema decides)", () => {
  it.each([
    ["an unknown field", body({ extra: "x" })],
    ["a field that could carry client content", body({ prompt: "hello" })],
    ["a missing token", { agent_version: "0.3.1", chart_version: "1.2.0" }],
    ["a missing agent_version", { token: TOKEN, chart_version: "1.2.0" }],
    ["a missing chart_version", { token: TOKEN, agent_version: "0.3.1" }],
    ["a token without the enr_ prefix", body({ token: "agk_" + "A".repeat(43) })],
    ["a token that is too long", body({ token: "enr_" + "A".repeat(500) })],
    ["a token that is not a string", body({ token: 12345 })],
    ["an empty version", body({ agent_version: "" })],
    ["a version over 50 characters", body({ chart_version: "1".repeat(51) })],
  ])("%s", async (_name, payload) => {
    const response = await post(payload);
    expect(response.status).toBe(400);
    expect(enrollAgent).not.toHaveBeenCalled();
  });

  it.each([
    ["not JSON", "this is not json"],
    ["an empty body", ""],
    ["a JSON list", "[1,2]"],
    ["JSON null", "null"],
    ["a JSON string", '"enr_abc"'],
  ])("%s", async (_name, payload) => {
    const response = await post(payload);
    expect(response.status).toBe(400);
    expect(enrollAgent).not.toHaveBeenCalled();
  });

  it("explains which field is wrong, in a body an agent can log", async () => {
    const response = await post(body({ agent_version: "" }));
    const json = await response.json();
    expect(json.error).toBe("invalid_request");
    expect(json.issues).toEqual(
      expect.arrayContaining([expect.objectContaining({ path: "agent_version" })]),
    );
  });

  it("never echoes the token or other values back, even when the request is invalid", async () => {
    const response = await post(body({ agent_version: "", [TOKEN]: "x" }));
    const text = await response.text();
    expect(text).not.toContain("A".repeat(43));
  });

  it("answers 413 for a body over 4 KB, without reading it into the schema", async () => {
    const response = await post(body({ agent_version: "x".repeat(5000) }));
    expect(response.status).toBe(413);
    expect(enrollAgent).not.toHaveBeenCalled();
  });

  it("answers 413 from Content-Length alone, without reading the body", async () => {
    let pulled = false;
    // highWaterMark 0: nothing is pulled until somebody actually reads
    const stream = new ReadableStream(
      {
        pull() {
          pulled = true;
        },
      },
      { highWaterMark: 0 },
    );
    const response = await raw(
      { "x-forwarded-for": freshIp(), "content-length": "10000000" },
      stream,
    );
    expect(response.status).toBe(413);
    expect(pulled).toBe(false);
  });

  it("stops reading a streamed body (no Content-Length) once it is over 4 KB", async () => {
    let chunks = 0;
    const stream = new ReadableStream({
      pull(controller) {
        chunks += 1;
        controller.enqueue(new TextEncoder().encode("x".repeat(1024)));
        if (chunks > 1000) controller.close();
      },
    });
    const response = await raw({ "x-forwarded-for": freshIp() }, stream);
    expect(response.status).toBe(413);
    expect(chunks).toBeLessThan(20);
    expect(enrollAgent).not.toHaveBeenCalled();
  });

  it("counts bytes, not characters: 3000 two-byte characters are over 4 KB", async () => {
    const response = await post(body({ agent_version: "é".repeat(3000) }));
    expect(response.status).toBe(413);
  });

  it("logs nothing, and not the token", async () => {
    await post(body({ extra: 1 }));
    expect(logged()).toBe("");
  });
});

describe("POST /api/agent/enroll: rate limit", () => {
  it("answers 429 with Retry-After once an address sends too many requests", async () => {
    const ip = freshIp();
    enrollAgent.mockResolvedValue(null);
    for (let i = 0; i < 20; i++) expect((await post(body(), { ip })).status).toBe(401);
    const limited = await post(body(), { ip });
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
    expect(await limited.text()).toBe("");
  });

  it("limits before it reads the body or asks the database", async () => {
    const ip = freshIp();
    enrollAgent.mockResolvedValue(null);
    for (let i = 0; i < 20; i++) await post(body(), { ip });
    enrollAgent.mockClear();
    // Over 4 KB would be a 413 if the body were looked at first; a limited caller gets 429 instead.
    const limited = await post("x".repeat(5000), { ip });
    expect(limited.status).toBe(429);
    expect(enrollAgent).not.toHaveBeenCalled();
  });

  it("counts invalid requests too, so malformed floods are limited as well", async () => {
    const ip = freshIp();
    for (let i = 0; i < 20; i++) expect((await post("garbage", { ip })).status).toBe(400);
    expect((await post(body(), { ip })).status).toBe(429);
  });

  it("keeps addresses apart", async () => {
    const busy = freshIp();
    enrollAgent.mockResolvedValue(null);
    for (let i = 0; i < 21; i++) await post(body(), { ip: busy });
    expect((await post(body(), { ip: freshIp() })).status).toBe(401);
  });

  it("uses the LAST address of X-Forwarded-For: the one the nearest proxy saw, which a caller cannot choose", async () => {
    const real = freshIp();
    enrollAgent.mockResolvedValue(null);
    // The caller invents a different first entry every time; the proxy appends the real address.
    for (let i = 0; i < 20; i++) await post(body(), { ip: `203.0.113.${i + 1}, ${real}` });
    expect((await post(body(), { ip: `198.51.100.7, ${real}` })).status).toBe(429);
    expect((await post(body(), { ip: `198.51.100.7, ${freshIp()}` })).status).toBe(401);
  });

  it("falls back to X-Real-IP, then to one shared bucket", async () => {
    const realIp = freshIp();
    enrollAgent.mockResolvedValue(null);
    const send = (headers: Record<string, string>) => raw(headers, JSON.stringify(body()));
    for (let i = 0; i < 20; i++) await send({ "x-real-ip": realIp });
    expect((await send({ "x-real-ip": realIp })).status).toBe(429);
    expect((await send({ "x-real-ip": freshIp() })).status).toBe(401);
  });
});

describe("POST /api/agent/enroll: our own failures", () => {
  it("answers 500 with no details when enrolling throws, never 401", async () => {
    enrollAgent.mockRejectedValue(new Error("db down"));
    const response = await post(body());
    expect(response.status).toBe(500);
    expect(await response.text()).toBe("");
  });

  it("logs the failure, with every token and key removed", async () => {
    enrollAgent.mockRejectedValue(new Error(`failed for ${TOKEN} and ${AGENT_KEY}`));
    await post(body());
    expect(logged()).toContain("enroll failed");
    expect(logged()).not.toContain("A".repeat(43));
    expect(logged()).not.toContain("B".repeat(43));
  });
});

describe("Cache-Control: no-store on every answer", () => {
  it.each([
    ["200", async () => post(body())],
    ["401", async () => (enrollAgent.mockResolvedValue(null), post(body()))],
    ["400 (schema)", async () => post(body({ extra: 1 }))],
    ["400 (not JSON)", async () => post("garbage")],
    ["413", async () => post(body({ agent_version: "x".repeat(5000) }))],
    ["500", async () => (enrollAgent.mockRejectedValue(new Error("db down")), post(body()))],
  ])("%s", async (_status, request) => {
    expect((await request()).headers.get("cache-control")).toBe("no-store");
  });

  it("429", async () => {
    const ip = freshIp();
    enrollAgent.mockResolvedValue(null);
    for (let i = 0; i < 20; i++) await post(body(), { ip });
    const limited = await post(body(), { ip });
    expect(limited.status).toBe(429);
    expect(limited.headers.get("cache-control")).toBe("no-store");
  });
});

describe("the route module", () => {
  it("handles POST only (anything else is answered 405 by Next)", () => {
    expect(Object.keys(route).sort()).toEqual(["POST"]);
  });
});
