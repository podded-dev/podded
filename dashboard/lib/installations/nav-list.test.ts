import { beforeEach, describe, expect, it, vi } from "vitest";

type Result = { data: unknown; error: unknown };
let result: Result = { data: [], error: null };
const calls: { method: string; args: unknown[] }[] = [];

function builder() {
  const chain: Record<string, unknown> = {};
  for (const method of ["select", "order"]) {
    chain[method] = (...args: unknown[]) => {
      calls.push({ method, args });
      return chain;
    };
  }
  chain.then = (resolve: (value: Result) => unknown) => resolve(result);
  return chain;
}
const from = vi.fn(() => builder());

vi.mock("@/lib/supabase/server", () => ({ createServerSupabase: async () => ({ from }) }));

import { listInstallationsForNav } from "./nav-list";

const A = "0b6ac2f4-3b7e-4d7c-8d2c-5a1f0e7b9c11";
const B = "1c7bd3a5-4c8f-4e8d-9e3d-6b2a1f8c0d22";
const SEEN = "2026-11-05T11:59:30.000Z";

beforeEach(() => {
  calls.length = 0;
  from.mockClear();
  result = { data: [], error: null };
});

describe("listInstallationsForNav", () => {
  it("gives the id, name and mode of each installation, newest first", async () => {
    result = {
      data: [
        { id: A, name: "paris-01", mode: "workspaces", last_seen_at: SEEN },
        { id: B, name: "lyon-02", mode: "chat", last_seen_at: SEEN },
      ],
      error: null,
    };

    await expect(listInstallationsForNav()).resolves.toEqual([
      { id: A, name: "paris-01", mode: "workspaces" },
      { id: B, name: "lyon-02", mode: "chat" },
    ]);
    expect(from).toHaveBeenCalledWith("installations");
    expect(calls.find((call) => call.method === "order")?.args).toEqual([
      "created_at",
      { ascending: false },
    ]);
  });

  it("asks only for what the navigation shows, never settings, tokens or credentials", async () => {
    await listInstallationsForNav();
    expect(calls.find((call) => call.method === "select")?.args[0]).toBe(
      "id, name, mode, last_seen_at",
    );
  });

  it.each([
    ["an old agent, which reports without a mode, as chat", null, SEEN, "chat"],
    ["a mode it does not understand as none reported", "quantum", SEEN, "chat"],
    ["a machine that was never seen as having no mode", null, null, null],
  ])("gives %s", async (_what, mode, last_seen_at, expected) => {
    result = { data: [{ id: A, name: "paris-01", mode, last_seen_at }], error: null };
    await expect(listInstallationsForNav()).resolves.toEqual([
      { id: A, name: "paris-01", mode: expected },
    ]);
  });

  it("gives an empty menu for an organization with no installation", async () => {
    await expect(listInstallationsForNav()).resolves.toEqual([]);
  });

  it("throws rather than hiding the machines when the query fails", async () => {
    result = { data: null, error: { message: "boom" } };
    await expect(listInstallationsForNav()).rejects.toThrow("Could not load installations.");
  });

  it("throws on a row it does not understand", async () => {
    result = {
      data: [{ id: "not-a-uuid", name: "paris-01", mode: "chat", last_seen_at: SEEN }],
      error: null,
    };
    await expect(listInstallationsForNav()).rejects.toThrow("Could not load installations.");
  });
});
