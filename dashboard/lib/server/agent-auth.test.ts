import { beforeEach, describe, expect, it, vi } from "vitest";

import { createMemoryRateLimiter } from "./rate-limit";
import { generateToken } from "./tokens";

type Result = { data: unknown; error: unknown };
const results: { lookup: Result; update: Result } = {
  lookup: { data: null, error: null },
  update: { data: null, error: null },
};
const calls: { table: string; method: string; args: unknown[] }[] = [];

function builder(table: string) {
  const chain: Record<string, unknown> = {};
  for (const method of ["select", "eq", "update"]) {
    chain[method] = (...args: unknown[]) => {
      calls.push({ table, method, args });
      return chain;
    };
  }
  chain.maybeSingle = async () => results.lookup;
  chain.then = (resolve: (value: Result) => unknown) => resolve(results.update);
  return chain;
}
vi.mock("./admin-client", () => ({
  createAdminClient: () => ({ from: (t: string) => builder(t) }),
}));

import { verifyAgentKey } from "./agent-auth";

const INSTALLATION = "0b6ac2f4-3b7e-4d7c-8d2c-5a1f0e7b9c11";
const ORG = "1c7bd3a5-4c8f-4e8d-9e3d-6b2a1f8c0d22";
const { plain: KEY, hash: HASH } = generateToken("agk_");

const request = (authorization?: string) =>
  new Request("https://dashboard.test/api/agent/settings", {
    headers: authorization === undefined ? {} : { authorization },
  });

const credential = (overrides: Record<string, unknown> = {}) => ({
  key_hash: HASH,
  revoked_at: null,
  installations: { id: INSTALLATION, org_id: ORG },
  ...overrides,
});

const limiter = () => createMemoryRateLimiter();

beforeEach(() => {
  calls.length = 0;
  results.lookup = { data: credential(), error: null };
  results.update = { data: null, error: null };
});

async function expect401(response: unknown) {
  expect(response).toBeInstanceOf(Response);
  const r = response as Response;
  expect(r.status).toBe(401);
  expect(await r.text()).toBe("");
}

describe("verifyAgentKey: the happy path", () => {
  it("returns the installation and organization of a valid key", async () => {
    await expect(verifyAgentKey(request(`Bearer ${KEY}`), { limiter: limiter() })).resolves.toEqual(
      {
        installationId: INSTALLATION,
        orgId: ORG,
      },
    );
  });

  it("looks the key up by its hash, never by the plain value", async () => {
    await verifyAgentKey(request(`Bearer ${KEY}`), { limiter: limiter() });
    const eq = calls.find((c) => c.table === "agent_credentials" && c.method === "eq");
    expect(eq?.args).toEqual(["key_hash", HASH]);
    expect(JSON.stringify(calls)).not.toContain(KEY);
  });

  it("records that the installation was just seen", async () => {
    const before = Date.now();
    await verifyAgentKey(request(`Bearer ${KEY}`), { limiter: limiter() });
    const update = calls.find((c) => c.table === "installations" && c.method === "update");
    const seen = new Date((update!.args[0] as { last_seen_at: string }).last_seen_at).getTime();
    expect(seen).toBeGreaterThanOrEqual(before);
    expect(seen).toBeLessThanOrEqual(Date.now());
    const eq = calls.find((c) => c.table === "installations" && c.method === "eq");
    expect(eq?.args).toEqual(["id", INSTALLATION]);
  });

  it("accepts the scheme in any case", async () => {
    await expect(
      verifyAgentKey(request(`bearer ${KEY}`), { limiter: limiter() }),
    ).resolves.toMatchObject({
      installationId: INSTALLATION,
    });
  });
});

describe("verifyAgentKey: 401, always the same empty answer", () => {
  it.each([
    ["no header", undefined],
    ["empty header", ""],
    ["wrong scheme", "Basic abc"],
    ["no key after Bearer", "Bearer "],
    ["a key without our prefix", "Bearer sk_abcdefghijklmnop"],
    ["an enrollment token instead of an agent key", `Bearer ${generateToken("enr_").plain}`],
    ["a key with characters we never produce", "Bearer agk_abc def"],
    ["a huge key", `Bearer agk_${"a".repeat(5000)}`],
  ])("%s", async (_name, header) => {
    await expect401(await verifyAgentKey(request(header), { limiter: limiter() }));
    // Rejected on the format alone: no database call.
    expect(calls).toEqual([]);
  });

  it("unknown key", async () => {
    results.lookup = { data: null, error: null };
    await expect401(await verifyAgentKey(request(`Bearer ${KEY}`), { limiter: limiter() }));
    expect(calls.some((c) => c.method === "update")).toBe(false);
  });

  it("revoked key", async () => {
    results.lookup = { data: credential({ revoked_at: "2026-11-01T00:00:00Z" }), error: null };
    await expect401(await verifyAgentKey(request(`Bearer ${KEY}`), { limiter: limiter() }));
    // A revoked key must not look like a machine that is still alive.
    expect(calls.some((c) => c.method === "update")).toBe(false);
  });

  it("a row whose stored hash is not the one asked for (constant-time recheck)", async () => {
    results.lookup = { data: credential({ key_hash: generateToken("agk_").hash }), error: null };
    await expect401(await verifyAgentKey(request(`Bearer ${KEY}`), { limiter: limiter() }));
  });

  it("says which scheme to use, and nothing about why it failed", async () => {
    const response = (await verifyAgentKey(request(), { limiter: limiter() })) as Response;
    expect(response.headers.get("www-authenticate")).toBe("Bearer");
  });
});

describe("verifyAgentKey: our own failures are not the agent's fault", () => {
  it("throws when the lookup fails, instead of telling the agent its key is bad", async () => {
    results.lookup = { data: null, error: { message: "db down" } };
    await expect(verifyAgentKey(request(`Bearer ${KEY}`), { limiter: limiter() })).rejects.toThrow(
      "Could not check the agent key.",
    );
  });

  it("throws when last_seen_at cannot be written", async () => {
    results.update = { data: null, error: { message: "db down" } };
    await expect(verifyAgentKey(request(`Bearer ${KEY}`), { limiter: limiter() })).rejects.toThrow(
      "Could not check the agent key.",
    );
  });

  it.each([
    ["no installation attached", { installations: null }],
    ["installations as a list", { installations: [] }],
    ["a missing hash", { key_hash: undefined }],
  ])(
    "throws on a credential row it does not understand (%s): our bug, not a bad key",
    async (_n, overrides) => {
      results.lookup = { data: credential(overrides), error: null };
      await expect(
        verifyAgentKey(request(`Bearer ${KEY}`), { limiter: limiter() }),
      ).rejects.toThrow("Could not check the agent key.");
    },
  );

  it("does not put the key in the error", async () => {
    results.lookup = { data: null, error: { message: `failed for ${KEY}` } };
    const error = await verifyAgentKey(request(`Bearer ${KEY}`), { limiter: limiter() }).catch(
      (e) => e,
    );
    expect(String(error.message)).not.toContain(KEY);
  });
});

describe("verifyAgentKey: rate limiting", () => {
  it("answers 429 with Retry-After once a key is over its limit", async () => {
    const tight = createMemoryRateLimiter({ limit: 2 });
    const options = { limiter: tight };
    await verifyAgentKey(request(`Bearer ${KEY}`), options);
    await verifyAgentKey(request(`Bearer ${KEY}`), options);
    const refused = (await verifyAgentKey(request(`Bearer ${KEY}`), options)) as Response;
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
    expect(await refused.text()).toBe("");
  });

  it("counts per key, so one noisy machine does not lock out another", async () => {
    const tight = createMemoryRateLimiter({ limit: 1 });
    const other = generateToken("agk_");
    await verifyAgentKey(request(`Bearer ${KEY}`), { limiter: tight });
    results.lookup = {
      data: credential({ key_hash: other.hash }),
      error: null,
    };
    await expect(
      verifyAgentKey(request(`Bearer ${other.plain}`), { limiter: tight }),
    ).resolves.toMatchObject({
      installationId: INSTALLATION,
    });
  });

  it("limits before it touches the database, and never keeps the plain key as a limiter key", async () => {
    const seen: string[] = [];
    const spy = {
      check: (key: string) => (
        seen.push(key),
        { allowed: false, remaining: 0, retryAfterSeconds: 5 }
      ),
    };
    const refused = (await verifyAgentKey(request(`Bearer ${KEY}`), { limiter: spy })) as Response;
    expect(refused.status).toBe(429);
    expect(calls).toEqual([]);
    expect(seen).toEqual([HASH]);
  });
});
