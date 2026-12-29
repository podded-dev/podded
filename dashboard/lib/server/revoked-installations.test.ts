import { beforeEach, describe, expect, it, vi } from "vitest";

type Result = { data: unknown; error: unknown };
let result: Result = { data: [], error: null };
const calls: { method: string; args: unknown[] }[] = [];
const createAdminClient = vi.fn(() => ({
  from: (table: string) => {
    calls.push({ method: "from", args: [table] });
    const chain: Record<string, unknown> = {};
    for (const method of ["select", "in"]) {
      chain[method] = (...args: unknown[]) => {
        calls.push({ method, args });
        return chain;
      };
    }
    chain.then = (resolve: (value: Result) => unknown) => resolve(result);
    return chain;
  },
}));
vi.mock("./admin-client", () => ({ createAdminClient: () => createAdminClient() }));

import { revokedInstallations } from "./revoked-installations";

const A = "0b6ac2f4-3b7e-4d7c-8d2c-5a1f0e7b9c11";
const B = "1c7bd3a5-4c8f-4e8d-9e3d-6b2a1f8c0d22";
const C = "2d8ce4b6-5d9a-4f9e-8f4e-7c3b2a9d1e33";
const REVOKED_AT = "2026-12-28T09:00:00+00:00";

beforeEach(() => {
  calls.length = 0;
  createAdminClient.mockClear();
  result = { data: [], error: null };
});

describe("revokedInstallations", () => {
  it("gives the installations with no agent key left that works", async () => {
    result = {
      data: [
        { installation_id: A, revoked_at: REVOKED_AT },
        { installation_id: B, revoked_at: null },
        { installation_id: B, revoked_at: REVOKED_AT },
      ],
      error: null,
    };
    // C never enrolled: it has no key to revoke.
    await expect(revokedInstallations([A, B, C])).resolves.toEqual(new Set([A]));
  });

  it("asks only about the installations it was given, and never reads a key's hash", async () => {
    await revokedInstallations([A, B]);
    expect(calls).toEqual([
      { method: "from", args: ["agent_credentials"] },
      { method: "select", args: ["installation_id, revoked_at"] },
      { method: "in", args: ["installation_id", [A, B]] },
    ]);
  });

  it("does not use the service role for nothing", async () => {
    await expect(revokedInstallations([])).resolves.toEqual(new Set());
    expect(createAdminClient).not.toHaveBeenCalled();
  });

  it("throws when the query fails", async () => {
    result = { data: null, error: { message: "boom" } };
    await expect(revokedInstallations([A])).rejects.toThrow("Could not load the installations.");
  });
});
