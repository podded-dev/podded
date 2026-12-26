import { describe, expect, it } from "vitest";

import { readJsonFixture } from "@/lib/render/golden.test-helper";

import {
  connectOpenRequestSchema,
  connectSaveRequestSchema,
  MCP_CONNECT_TOKEN_PATTERN,
  MCP_CONNECT_TOKEN_PREFIX,
} from "./connect";

const TOKEN = "mcl_" + "A".repeat(43);
const SEALED = (
  readJsonFixture("api/secrets-response.json") as {
    secrets: { fingerprint: string; ciphertext: string }[];
  }
).secrets[0];
const sealed = { server: "linear", version: 1, ...SEALED };
const pick = ({ server, version, fingerprint, ciphertext }: typeof sealed & { kind?: string }) => ({
  server,
  version,
  fingerprint,
  ciphertext,
});

describe("a connect link's token", () => {
  it("is mcl_ and 32 random bytes in url-safe base64", () => {
    expect(MCP_CONNECT_TOKEN_PREFIX).toBe("mcl_");
    expect(MCP_CONNECT_TOKEN_PATTERN.test(TOKEN)).toBe(true);
  });

  it.each(["", "enr_" + "A".repeat(43), "mcl_short", TOKEN + "/", `${TOKEN}A`])(
    "refuses %j",
    (token) => {
      expect(connectOpenRequestSchema.safeParse({ token }).success).toBe(false);
    },
  );
});

describe("what the connect page sends to store tokens", () => {
  const save = (tokens: unknown, extra: Record<string, unknown> = {}) =>
    connectSaveRequestSchema.safeParse({ token: TOKEN, tokens, ...extra });

  it("is the link's token and ciphertext with what the page shows, per server", () => {
    expect(save([pick(sealed)]).success).toBe(true);
  });

  it("is strict: a plain key in any field is refused before anything is stored", () => {
    expect(save([{ ...pick(sealed), value: "lin_api_0123" }]).success).toBe(false);
    expect(save([pick(sealed)], { value: "lin_api_0123" }).success).toBe(false);
    expect(save([{ ...pick(sealed), ciphertext: "lin_api_0123" }]).success).toBe(false);
  });

  it("names each server once, and at least one", () => {
    expect(save([]).success).toBe(false);
    expect(save([pick(sealed), pick(sealed)]).success).toBe(false);
    expect(save([pick(sealed), pick({ ...sealed, server: "sentry" })]).success).toBe(true);
    expect(save([pick({ ...sealed, server: "linear_alice" })]).success).toBe(false);
  });
});
