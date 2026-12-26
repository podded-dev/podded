import { describe, expect, it } from "vitest";

import { openSecret, parseSecretKeys, sealSecret, SecretKeyError } from "./secret-box";

// Two 32-byte keys, as `openssl rand -base64 32` prints them. Test values only.
const KEY_1 = "ZGVtbyBrZXkgb25lIC0gMzIgYnl0ZXMgbG9uZyEhISE=";
const KEY_2 = "ZGVtbyBrZXkgdHdvIC0gMzIgYnl0ZXMgbG9uZyEhISE=";
const KEYS = parseSecretKeys(`v1:${KEY_1}`);
const KEY = "tok-0123456789abcdef";

describe("sealSecret", () => {
  it("can be opened again with the same key", () => {
    expect(openSecret(sealSecret(KEY, KEYS), KEYS)).toBe(KEY);
  });

  it("says which key sealed it, so the key can be rotated", () => {
    expect(sealSecret(KEY, KEYS)).toMatch(/^v1:[A-Za-z0-9+/]+={0,2}$/);
  });

  it("never repeats itself: a fresh IV per record, so the same key seals differently", () => {
    const sealed = Array.from({ length: 50 }, () => sealSecret(KEY, KEYS));
    expect(new Set(sealed).size).toBe(50);
  });

  it("keeps nothing of the plain text", () => {
    const sealed = sealSecret(KEY, KEYS);
    expect(sealed).not.toContain(KEY);
    expect(Buffer.from(sealed.split(":")[1], "base64").toString("latin1")).not.toContain(KEY);
  });

  it("carries the IV and the authentication tag with the ciphertext", () => {
    // 12 bytes of IV + 16 of tag + as many bytes as the secret has.
    const body = Buffer.from(sealSecret(KEY, KEYS).split(":")[1], "base64");
    expect(body.length).toBe(12 + 16 + KEY.length);
  });

  it("seals a secret with every character a provider key may have", () => {
    const awkward = "sk-/+=_.~!@#$%^&*()[]{}|;'\"<>,?";
    expect(openSecret(sealSecret(awkward, KEYS), KEYS)).toBe(awkward);
  });
});

describe("openSecret", () => {
  it("refuses a changed ciphertext rather than returning something else", () => {
    const body = Buffer.from(sealSecret(KEY, KEYS).split(":")[1], "base64");
    body[body.length - 1] ^= 0xff;
    expect(() => openSecret(`v1:${body.toString("base64")}`, KEYS)).toThrow(SecretKeyError);
  });

  it("refuses a record sealed with a key it does not have", () => {
    const other = parseSecretKeys(`v2:${KEY_2}`);
    expect(() => openSecret(sealSecret(KEY, other), KEYS)).toThrow(SecretKeyError);
  });

  it("refuses anything that is not a sealed record", () => {
    for (const bad of ["", "v1:", KEY, "v1 " + KEY, `v1:${KEY_1}`, "1:AAAA"]) {
      expect(() => openSecret(bad, KEYS)).toThrow(SecretKeyError);
    }
  });

  it("opens a record sealed with an older key while a newer one seals", () => {
    const rotated = parseSecretKeys(`v2:${KEY_2},v1:${KEY_1}`);
    const old = sealSecret(KEY, KEYS);
    expect(openSecret(old, rotated)).toBe(KEY);
    expect(sealSecret(KEY, rotated).startsWith("v2:")).toBe(true);
  });
});

describe("parseSecretKeys", () => {
  it("seals with the first key listed", () => {
    expect(sealSecret(KEY, parseSecretKeys(`v7:${KEY_1},v1:${KEY_2}`)).startsWith("v7:")).toBe(
      true,
    );
  });

  it("refuses a key that is not 32 bytes, so AES-256 is never given a short key", () => {
    expect(() => parseSecretKeys("v1:c2hvcnQ=")).toThrow(SecretKeyError);
  });

  it("refuses a list without a version, a repeated version, or no key at all", () => {
    for (const bad of ["", KEY_1, `${KEY_1},v1:${KEY_2}`, `v1:${KEY_1},v1:${KEY_2}`, "v1:"]) {
      expect(() => parseSecretKeys(bad)).toThrow(SecretKeyError);
    }
  });

  it("never puts a key value in the message, only its name", () => {
    try {
      parseSecretKeys(`v1:${KEY_1},v1:${KEY_2}`);
      expect.unreachable();
    } catch (error) {
      expect((error as Error).message).not.toContain(KEY_1);
      expect((error as Error).message).toContain("v1");
    }
  });
});
