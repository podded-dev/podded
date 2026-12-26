import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  AGENT_KEY_PREFIX,
  ENROLLMENT_TOKEN_PREFIX,
  MCP_CONNECT_TOKEN_PATTERN,
  MCP_CONNECT_TOKEN_PREFIX,
} from "@/lib/contracts";

import { generateToken, hashToken } from "./tokens";

describe("generateToken", () => {
  it.each([ENROLLMENT_TOKEN_PREFIX, AGENT_KEY_PREFIX, MCP_CONNECT_TOKEN_PREFIX] as const)(
    "starts with %s",
    (prefix) => {
      expect(generateToken(prefix).plain.startsWith(prefix)).toBe(true);
    },
  );

  it("makes a connect link's token as the connect page's contract reads it", () => {
    expect(generateToken(MCP_CONNECT_TOKEN_PREFIX).plain).toMatch(MCP_CONNECT_TOKEN_PATTERN);
  });

  it("uses the prefixes the agent API contract expects", () => {
    expect(ENROLLMENT_TOKEN_PREFIX).toBe("enr_");
    expect(AGENT_KEY_PREFIX).toBe("agk_");
  });

  it("carries at least 32 random bytes (43 url-safe base64 characters)", () => {
    const { plain } = generateToken("enr_");
    const body = plain.slice("enr_".length);
    expect(body).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(Buffer.from(body, "base64url").length).toBeGreaterThanOrEqual(32);
  });

  it("returns the SHA-256 of the plain value as lowercase hex", () => {
    const { plain, hash } = generateToken("agk_");
    expect(hash).toBe(createHash("sha256").update(plain).digest("hex"));
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("never repeats, and the hash does not contain the secret", () => {
    const tokens = Array.from({ length: 500 }, () => generateToken("enr_"));
    expect(new Set(tokens.map((t) => t.plain)).size).toBe(500);
    expect(new Set(tokens.map((t) => t.hash)).size).toBe(500);
    for (const { plain, hash } of tokens) expect(hash).not.toContain(plain.slice(4));
  });

  it("rejects a prefix that is not one of ours", () => {
    // @ts-expect-error only enr_, agk_ and mcl_ are allowed
    expect(() => generateToken("sk_")).toThrow();
  });
});

describe("hashToken", () => {
  it("is SHA-256 hex of the exact string", () => {
    expect(hashToken("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });

  it("agrees with generateToken", () => {
    const { plain, hash } = generateToken("enr_");
    expect(hashToken(plain)).toBe(hash);
  });

  it("is case and whitespace sensitive (no normalisation that would widen what matches)", () => {
    expect(hashToken("Enr_x")).not.toBe(hashToken("enr_x"));
    expect(hashToken("enr_x ")).not.toBe(hashToken("enr_x"));
  });
});
