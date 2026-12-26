import { beforeEach, describe, expect, it, vi } from "vitest";

type Result = { data: unknown; error: unknown };
const calls: { method: string; args: unknown[] }[] = [];
let result: Result = { data: null, error: null };

vi.mock("./admin-client", () => ({
  createAdminClient: () => {
    const chain: Record<string, unknown> = {};
    for (const method of ["from", "select", "eq", "upsert", "delete"]) {
      chain[method] = (...args: unknown[]) => (calls.push({ method, args }), chain);
    }
    chain.maybeSingle = async () => result;
    chain.then = (resolve: (value: Result) => unknown) => Promise.resolve(result).then(resolve);
    return chain;
  },
}));

import {
  clearGatewayProviderKey,
  getGatewayProviderKey,
  hasGatewayProviderKey,
} from "./credentials";
import { parseSecretKeys, sealSecret } from "./secret-box";

const INSTALLATION = "2d8ce4b6-5d9a-4f9e-8f4e-7c3b2a9d1e33";
const KEYS = parseSecretKeys("v1:ZGVtbyBrZXkgb25lIC0gMzIgYnl0ZXMgbG9uZyEhISE=");
const PROVIDER_KEY = "tok-0123456789abcdef";

beforeEach(() => {
  calls.length = 0;
  result = { data: null, error: null };
});

describe("getGatewayProviderKey", () => {
  it("opens the stored record", async () => {
    result = { data: { sealed: sealSecret(PROVIDER_KEY, KEYS) }, error: null };
    await expect(getGatewayProviderKey(INSTALLATION, KEYS)).resolves.toBe(PROVIDER_KEY);
  });

  it("is null when the installation has none", async () => {
    await expect(getGatewayProviderKey(INSTALLATION, KEYS)).resolves.toBeNull();
  });

  it("reads only this installation's row of this kind", async () => {
    await getGatewayProviderKey(INSTALLATION, KEYS);
    expect(calls).toEqual([
      { method: "from", args: ["installation_credentials"] },
      { method: "select", args: ["sealed"] },
      { method: "eq", args: ["installation_id", INSTALLATION] },
      { method: "eq", args: ["kind", "gateway_provider_key"] },
    ]);
  });

  it("throws rather than returning nothing when a record cannot be opened", async () => {
    result = { data: { sealed: "v9:QUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUE=" }, error: null };
    await expect(getGatewayProviderKey(INSTALLATION, KEYS)).rejects.toThrow();
  });

  it("throws when the read fails, so a machine is never told there is no key", async () => {
    result = { data: null, error: { message: "boom" } };
    await expect(getGatewayProviderKey(INSTALLATION, KEYS)).rejects.toThrow();
  });
});

describe("hasGatewayProviderKey", () => {
  it("says whether there is one without opening it", async () => {
    result = { data: { installation_id: INSTALLATION }, error: null };
    await expect(hasGatewayProviderKey(INSTALLATION)).resolves.toBe(true);
    expect(calls).toContainEqual({ method: "select", args: ["installation_id"] });
  });

  it("is false when there is none", async () => {
    await expect(hasGatewayProviderKey(INSTALLATION)).resolves.toBe(false);
  });
});

describe("clearGatewayProviderKey", () => {
  it("deletes this installation's row of this kind", async () => {
    await clearGatewayProviderKey(INSTALLATION);
    expect(calls).toEqual([
      { method: "from", args: ["installation_credentials"] },
      { method: "delete", args: [] },
      { method: "eq", args: ["installation_id", INSTALLATION] },
      { method: "eq", args: ["kind", "gateway_provider_key"] },
    ]);
  });

  it("throws when the delete fails, so nobody is told the key is gone while it is not", async () => {
    result = { data: null, error: { message: "boom" } };
    await expect(clearGatewayProviderKey(INSTALLATION)).rejects.toThrow();
  });
});
