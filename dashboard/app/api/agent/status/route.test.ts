import { beforeEach, describe, expect, it, vi } from "vitest";

const verifyAgentKey = vi.fn();
vi.mock("@/lib/server/agent-auth", () => ({
  verifyAgentKey: (request: Request) => verifyAgentKey(request),
}));

const recordAgentStatus = vi.fn();
vi.mock("@/lib/server/agent-status", () => ({
  recordAgentStatus: (id: string, report: unknown) => recordAgentStatus(id, report),
}));

import * as route from "./route";
import { POST } from "./route";

const INSTALLATION = "2d8ce4b6-5d9a-4f9e-8f4e-7c3b2a9d1e33";
const ORG = "0b6ac2f4-3b7e-4d7c-8d2c-5a1f0e7b9c11";
const KEY = "agk_" + "K".repeat(43);

const report = (overrides: Record<string, unknown> = {}) => ({
  applied_version: 4,
  state: "ok",
  error: null,
  agent_version: "0.1.0",
  chart_version: "0.1.0",
  selfcheck: {
    passed: 12,
    failed: 0,
    skipped: 1,
    lockdown_enabled: true,
    checks: [{ name: "chat app -> internet is blocked", result: "pass" }],
  },
  ...overrides,
});

/** The report with one field left out. */
const without = (key: string) => {
  const copy: Record<string, unknown> = { ...report() };
  delete copy[key];
  return copy;
};

const selfcheck = (overrides: Record<string, unknown> = {}) => ({
  ...report().selfcheck,
  ...overrides,
});

function post(payload: unknown, headers: Record<string, string> = {}) {
  return POST(
    new Request("https://dashboard.test/api/agent/status", {
      method: "POST",
      headers: { authorization: `Bearer ${KEY}`, "content-type": "application/json", ...headers },
      body: typeof payload === "string" ? payload : JSON.stringify(payload),
    }),
  );
}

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
  verifyAgentKey.mockReset();
  recordAgentStatus.mockReset();
  verifyAgentKey.mockResolvedValue({ installationId: INSTALLATION, orgId: ORG });
  recordAgentStatus.mockResolvedValue("recorded");
  for (const spy of logSpies) spy.mockReset().mockImplementation(() => {});
});

describe("204: the report was stored", () => {
  it("answers 204 with no body, not cacheable", async () => {
    const response = await post(report());
    expect(response.status).toBe(204);
    expect(await response.text()).toBe("");
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("stores the report for the installation of the key, never for one the body names", async () => {
    await post(report());
    expect(recordAgentStatus).toHaveBeenCalledWith(INSTALLATION, report());
  });

  it.each([
    ["applying", report({ state: "applying" })],
    ["ok with no applied version yet", report({ applied_version: null })],
    [
      "error with its code and message",
      report({ state: "error", error: { code: "model_download_failed", message: "disk full" } }),
    ],
    [
      "a failing selfcheck",
      report({ selfcheck: selfcheck({ failed: 1, checks: [{ name: "x", result: "fail" }] }) }),
    ],
    ["no checks at all", report({ selfcheck: selfcheck({ checks: [] }) })],
    [
      "exactly 50 checks",
      report({
        selfcheck: selfcheck({
          checks: Array.from({ length: 50 }, () => ({ name: "c", result: "skip" })),
        }),
      }),
    ],
    ["the largest version the database can hold", report({ applied_version: 2147483647 })],
    [
      "50 checks of 200 control characters, each escaped to 6 bytes in JSON (about 60 KB)",
      report({
        selfcheck: selfcheck({
          checks: Array.from({ length: 50 }, () => ({
            name: "\u0001".repeat(200),
            result: "pass",
          })),
        }),
      }),
    ],
    [
      "text of exactly 200 characters",
      report({ state: "error", error: { code: "x", message: "m".repeat(200) } }),
    ],
  ])("accepts %s", async (_name, payload) => {
    expect((await post(payload)).status).toBe(204);
  });

  it("logs nothing", async () => {
    await post(report());
    expect(logged()).toBe("");
  });
});

describe("401 and 429: the key decides first", () => {
  it("hands back the 401 for a bad or revoked key, and reads and stores nothing", async () => {
    verifyAgentKey.mockResolvedValue(new Response(null, { status: 401 }));
    const response = await post(report());
    expect(response.status).toBe(401);
    expect(await response.text()).toBe("");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(recordAgentStatus).not.toHaveBeenCalled();
  });

  it("answers 401 before it looks at the body: a bad key learns nothing about it", async () => {
    verifyAgentKey.mockResolvedValue(new Response(null, { status: 401 }));
    expect((await post("not json at all")).status).toBe(401);
  });

  it("hands back the 429 of the rate limiter, with its Retry-After", async () => {
    verifyAgentKey.mockResolvedValue(
      new Response(null, { status: 429, headers: { "Retry-After": "9" } }),
    );
    const response = await post(report());
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("9");
    expect(response.headers.get("cache-control")).toBe("no-store");
  });
});

const HARDWARE = {
  ram_mb: 16384,
  disk_free_mb: 90000,
  cpu_cores: 8,
  gpu_count: 0,
  gpu_memory_mb: 0,
};

describe("400: the contract schema decides", () => {
  it.each([
    ["an unknown field", report({ extra: "x" })],
    ["a field that could carry client content", report({ prompt: "hello" })],
    ["an unknown field inside the selfcheck", report({ selfcheck: selfcheck({ log: "x" }) })],
    [
      "an unknown field inside a check",
      report({ selfcheck: selfcheck({ checks: [{ name: "c", result: "pass", output: "x" }] }) }),
    ],
    [
      "an unknown field inside the error",
      report({ state: "error", error: { code: "x", message: "y", stack: "z" } }),
    ],
    [
      "an unknown field inside the hardware (a CPU model, a path)",
      report({ hardware: { ...HARDWARE, cpu_model: "Xeon" } }),
    ],
    [
      "text where the hardware wants a number",
      report({ hardware: { ...HARDWARE, ram_mb: "16 GB" } }),
    ],
    ["a missing state", without("state")],
    ["a missing selfcheck", without("selfcheck")],
    ["a state the agent may not report", report({ state: "pending" })],
    ["error without an error", report({ state: "error", error: null })],
    [
      "an error on a state that is not error",
      report({ state: "ok", error: { code: "x", message: "y" } }),
    ],
    [
      "an error code with capitals",
      report({ state: "error", error: { code: "Bad Code", message: "y" } }),
    ],
    [
      "an error message over 200 characters",
      report({ state: "error", error: { code: "x", message: "m".repeat(201) } }),
    ],
    [
      "a check name over 200 characters",
      report({ selfcheck: selfcheck({ checks: [{ name: "n".repeat(201), result: "pass" }] }) }),
    ],
    [
      "an empty check name",
      report({ selfcheck: selfcheck({ checks: [{ name: "", result: "pass" }] }) }),
    ],
    [
      "a check result that is not pass, fail or skip",
      report({ selfcheck: selfcheck({ checks: [{ name: "c", result: "maybe" }] }) }),
    ],
    [
      "more than 50 checks",
      report({
        selfcheck: selfcheck({
          checks: Array.from({ length: 51 }, () => ({ name: "c", result: "pass" })),
        }),
      }),
    ],
    ["a version label over 50 characters", report({ agent_version: "1".repeat(51) })],
    ["an empty chart version", report({ chart_version: "" })],
    ["an applied version of 0", report({ applied_version: 0 })],
    ["an applied version the database cannot hold", report({ applied_version: 2147483648 })],
    ["a negative applied version", report({ applied_version: -1 })],
    ["an applied version that is not whole", report({ applied_version: 1.5 })],
    ["an applied version that is a string", report({ applied_version: "4" })],
    ["a negative count", report({ selfcheck: selfcheck({ passed: -1 }) })],
    [
      "lockdown_enabled as a string",
      report({ selfcheck: selfcheck({ lockdown_enabled: "true" }) }),
    ],
  ])("%s", async (_name, payload) => {
    const response = await post(payload);
    expect(response.status).toBe(400);
    expect(recordAgentStatus).not.toHaveBeenCalled();
  });

  it.each([
    ["not JSON", "this is not json"],
    ["an empty body", ""],
    ["a JSON list", "[1,2]"],
    ["JSON null", "null"],
    ["a JSON string", '"ok"'],
  ])("%s", async (_name, payload) => {
    expect((await post(payload)).status).toBe(400);
    expect(recordAgentStatus).not.toHaveBeenCalled();
  });

  it("names the field that is wrong, in a body an agent can log", async () => {
    const json = await (await post(report({ agent_version: "" }))).json();
    expect(json.error).toBe("invalid_request");
    expect(json.issues).toEqual(
      expect.arrayContaining([expect.objectContaining({ path: "agent_version" })]),
    );
  });

  it("never echoes what was sent, not even a secret in free text", async () => {
    const response = await post(
      report({
        state: "error",
        error: { code: "x", message: "m".repeat(201) + " enr_" + "S".repeat(43) },
      }),
    );
    expect(response.status).toBe(400);
    expect(await response.text()).not.toContain("S".repeat(43));
  });

  it("answers 413 for a body over 128 KB", async () => {
    const response = await post(report({ agent_version: "x".repeat(140000) }));
    expect(response.status).toBe(413);
    expect(recordAgentStatus).not.toHaveBeenCalled();
  });

  it("is not cacheable", async () => {
    expect((await post("garbage")).headers.get("cache-control")).toBe("no-store");
  });

  it("logs nothing about an invalid report", async () => {
    await post(report({ extra: 1 }));
    expect(logged()).toBe("");
  });
});

describe("the machine key (#286)", () => {
  const machineKey = {
    recipient: "age17skzq8ksmgm688agygthln8657rsne7m3cn8dau4gmnaxy4ytuzq6mvg9a",
    fingerprint: "1621 f426 e5da ea78 8939 9243 1d76 9033",
  };

  it("stores a key whose fingerprint is its recipient's", async () => {
    const response = await post(report({ mode: "workspaces", machine_key: machineKey }));
    expect(response.status).toBe(204);
    expect(recordAgentStatus).toHaveBeenCalledWith(
      INSTALLATION,
      report({ mode: "workspaces", machine_key: machineKey }),
    );
  });

  it("refuses a fingerprint that is not its recipient's, and stores nothing", async () => {
    // Another real key's fingerprint: the shape is right, the key is not.
    const fingerprint = "54fa 1757 4a45 eec0 713a ade2 33ce e992";
    const response = await post(report({ machine_key: { ...machineKey, fingerprint } }));
    expect(response.status).toBe(400);
    const json = await response.json();
    expect(json.issues).toEqual([expect.objectContaining({ path: "machine_key.fingerprint" })]);
    expect(recordAgentStatus).not.toHaveBeenCalled();
  });
});

describe("400: an applied version that does not exist for the installation", () => {
  it("says so on the applied_version field, and stores nothing", async () => {
    recordAgentStatus.mockResolvedValue("unknown_version");
    const response = await post(report({ applied_version: 99 }));
    expect(response.status).toBe(400);
    const json = await response.json();
    expect(json.issues).toEqual([expect.objectContaining({ path: "applied_version" })]);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });
});

describe("500: our own failures", () => {
  it("answers 500 with no details when storing throws, never 204 or 401", async () => {
    recordAgentStatus.mockRejectedValue(new Error("Could not record the status."));
    const response = await post(report());
    expect(response.status).toBe(500);
    expect(await response.text()).toBe("");
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("answers 500 when the key check itself fails", async () => {
    verifyAgentKey.mockRejectedValue(new Error("Could not check the agent key."));
    expect((await post(report())).status).toBe(500);
  });

  it("logs the failure with every key removed", async () => {
    recordAgentStatus.mockRejectedValue(new Error(`failed for ${KEY}`));
    await post(report());
    expect(logged()).toContain("status failed");
    expect(logged()).not.toContain("K".repeat(43));
  });
});

describe("the route module", () => {
  it("handles POST only (anything else is answered 405 by Next)", () => {
    expect(Object.keys(route).sort()).toEqual(["POST"]);
  });
});
