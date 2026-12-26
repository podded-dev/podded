import { beforeEach, describe, expect, it, vi } from "vitest";

const calls: { method: string; args: unknown[] }[] = [];
let result: { data: unknown; error: unknown } = { data: null, error: null };
vi.mock("@/lib/supabase/client", () => ({
  createBrowserSupabase: () => {
    const chain: Record<string, unknown> = {};
    for (const method of ["from", "select", "eq"]) {
      chain[method] = (...args: unknown[]) => {
        calls.push({ method, args });
        return chain;
      };
    }
    chain.maybeSingle = async () => result;
    return chain;
  },
}));

import { checkEnrolled } from "./check-enrolled";

beforeEach(() => {
  calls.length = 0;
  result = { data: null, error: null };
});

describe("checkEnrolled", () => {
  it.each(["connected", "applying", "ok", "error"])(
    "is true once the state is %s",
    async (state) => {
      result = { data: { state }, error: null };
      await expect(checkEnrolled("i-1")).resolves.toBe(true);
    },
  );

  it("is false while the installation is pending", async () => {
    result = { data: { state: "pending" }, error: null };
    await expect(checkEnrolled("i-1")).resolves.toBe(false);
  });

  it("is false when the installation cannot be seen (row level security hides it)", async () => {
    await expect(checkEnrolled("i-1")).resolves.toBe(false);
  });

  it("throws when the read fails, so 'could not check' is not mistaken for 'not yet'", async () => {
    result = { data: null, error: { message: "offline" } };
    await expect(checkEnrolled("i-1")).rejects.toThrow("Could not check the installation.");
  });

  it("reads only the state of that one installation", async () => {
    result = { data: { state: "pending" }, error: null };
    await checkEnrolled("i-1");
    expect(calls).toEqual([
      { method: "from", args: ["installations"] },
      { method: "select", args: ["state"] },
      { method: "eq", args: ["id", "i-1"] },
    ]);
  });
});
