import { describe, expect, it } from "vitest";

import { generateToken } from "./tokens";
import { redact } from "./redact";

const REDACTED = "[redacted]";
const enr = generateToken("enr_").plain;
const agk = generateToken("agk_").plain;
const jwt =
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJyb2xlIjoic2VydmljZV9yb2xlIn0.c2lnbmF0dXJlLXZhbHVl";

describe("redact strings", () => {
  it.each([
    ["an enrollment token", `token is ${enr} ok`, enr],
    ["an agent key", `key ${agk}.`, agk],
    ["a connect link", `link mcl_${"A".repeat(43)} opened`, "A".repeat(43)],
    ["a Supabase JWT", `using ${jwt} now`, jwt],
    ["a Supabase secret key", "sb_secret_AbCdEf123456_xyz here", "AbCdEf123456_xyz"],
    ["a SHA-256 hash", `hash ${"a1".repeat(32)}`, "a1".repeat(32)],
  ])("removes %s", (_name, input, secret) => {
    const out = redact(input) as string;
    expect(out).not.toContain(secret);
    expect(out).toContain(REDACTED);
  });

  it("removes whatever follows Bearer, in any case", () => {
    for (const header of ["Bearer abc.def", "bearer   zzz-123", "BEARER x_y"]) {
      const out = redact(`Authorization: ${header}`) as string;
      expect(out).not.toMatch(/abc|zzz|x_y/);
    }
  });

  it("redacts every occurrence, not just the first", () => {
    const out = redact(`${enr} and ${enr} and ${agk}`) as string;
    expect(out.match(/\[redacted\]/g)).toHaveLength(3);
  });

  it("leaves ordinary text, ids and short words alone", () => {
    const text = "agent 0b6ac2f4-3b7e-4d7c-8d2c-5a1f0e7b9c11 enrolled; enr_ prefix; key rotated";
    expect(redact(text)).toBe(text);
  });
});

describe("redact strings glued to other characters", () => {
  it.each([
    ["after an underscore", `my_${agk}`, agk.slice(4)],
    ["after a letter", `x${enr}`, enr.slice(4)],
    ["inside key=value", `agent_key=${agk}`, agk.slice(4)],
    ["a hash after an underscore", `key_hash_${"b2".repeat(32)}`, "b2".repeat(32)],
    ["a hash inside quotes", `"${"c3".repeat(32)}"`, "c3".repeat(32)],
  ])("%s", (_name, input, secret) => {
    expect(redact(input) as string).not.toContain(secret);
  });

  it("does not eat a longer hex string that is not a hash", () => {
    const hex = "ab".repeat(40); // 80 chars: not a SHA-256
    expect(redact(hex)).toBe(hex);
  });
});

describe("redact objects", () => {
  it("redacts values under sensitive keys whatever they contain", () => {
    const out = redact({
      token: "plain-looking",
      agent_key: "x",
      Authorization: "y",
      password: "p",
      service_role_key: "k",
      key_hash: "h",
      cookie: "c",
      name: "Server 1",
    }) as Record<string, unknown>;
    expect(out).toEqual({
      token: REDACTED,
      agent_key: REDACTED,
      Authorization: REDACTED,
      password: REDACTED,
      service_role_key: REDACTED,
      key_hash: REDACTED,
      cookie: REDACTED,
      name: "Server 1",
    });
  });

  it.each(["agentKey", "accessToken", "enrollmentToken", "keyHash", "serviceRoleKey", "apiKey"])(
    "redacts the camelCase field %s",
    (key) => {
      expect((redact({ [key]: "x" }) as Record<string, unknown>)[key]).toBe(REDACTED);
    },
  );

  it("does not mistake ordinary camelCase fields for secrets", () => {
    const input = { installationId: "i", lastSeenAt: "t", monkey: "m", turkey: "t" };
    expect(redact(input)).toEqual(input);
  });

  it("keeps dates readable and does not expand binary data", () => {
    const out = redact({
      at: new Date("2026-11-05T12:00:00.000Z"),
      raw: Buffer.from(agk),
    }) as Record<string, unknown>;
    expect(out.at).toBe("2026-11-05T12:00:00.000Z");
    expect(out.raw).toBe("[binary]");
  });

  it("goes into Maps and Sets", () => {
    const out = redact({ m: new Map([["note", enr]]), s: new Set([agk]) });
    expect(JSON.stringify(out)).not.toContain(enr.slice(4));
    expect(JSON.stringify(out)).not.toContain(agk.slice(4));
  });

  it("redacts a secret used as an object key, including a Map key", () => {
    const out = JSON.stringify(redact({ [enr]: 1, m: new Map([[agk, 2]]) }));
    expect(out).not.toContain(enr.slice(4));
    expect(out).not.toContain(agk.slice(4));
  });

  it("turns values JSON cannot carry into plain text, so the result always serialises", () => {
    const out = redact({ big: BigInt(10), fn: () => 1, sym: Symbol("x") }) as Record<
      string,
      unknown
    >;
    expect(out.big).toBe("10");
    expect(out.fn).toBe("[function]");
    expect(out.sym).toBe("[symbol]");
    expect(() => JSON.stringify(out)).not.toThrow();
  });

  it("keeps an Error's cause, redacted", () => {
    const out = redact(new Error("outer", { cause: new Error(`inner ${agk}`) })) as {
      cause: { message: string };
    };
    expect(out.cause.message).toContain(REDACTED);
    expect(out.cause.message).not.toContain(agk.slice(4));
  });

  it("goes into nested objects and arrays", () => {
    const out = redact({
      request: { headers: [`Bearer ${agk}`], body: { items: [{ note: `got ${enr}` }] } },
    });
    expect(JSON.stringify(out)).not.toContain(agk.slice(4));
    expect(JSON.stringify(out)).not.toContain(enr.slice(4));
  });

  it("redacts Error messages and keeps the error recognisable", () => {
    const out = redact(new Error(`failed for ${agk}`)) as { name: string; message: string };
    expect(out.name).toBe("Error");
    expect(out.message).not.toContain(agk.slice(4));
  });

  it("does not change its input", () => {
    const input = { token: "t", nested: { note: enr } };
    const copy = structuredClone(input);
    redact(input);
    expect(input).toEqual(copy);
  });

  it("survives circular references and very deep objects", () => {
    const loop: Record<string, unknown> = { note: enr };
    loop.self = loop;
    expect(JSON.stringify(redact(loop))).not.toContain(enr.slice(4));

    let deep: Record<string, unknown> = { note: enr };
    for (let i = 0; i < 200; i++) deep = { next: deep };
    expect(() => redact(deep)).not.toThrow();
    expect(JSON.stringify(redact(deep))).not.toContain(enr.slice(4));
  });

  it("keeps an object that is merely referenced twice (only real cycles are dropped)", () => {
    const shared = { note: "same" };
    expect(redact({ a: shared, b: shared })).toEqual({ a: { note: "same" }, b: { note: "same" } });
  });

  it("passes numbers, booleans, null and undefined through", () => {
    expect(redact(3)).toBe(3);
    expect(redact(true)).toBe(true);
    expect(redact(null)).toBeNull();
    expect(redact(undefined)).toBeUndefined();
  });
});
