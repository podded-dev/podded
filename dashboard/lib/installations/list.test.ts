import { beforeEach, describe, expect, it, vi } from "vitest";

type Result = { data: unknown; error: unknown };
const results: Record<string, Result> = {};
const calls: { table: string; method: string; args: unknown[] }[] = [];

function builder(table: string) {
  const chain: Record<string, unknown> = {};
  for (const method of ["select", "order", "in"]) {
    chain[method] = (...args: unknown[]) => {
      calls.push({ table, method, args });
      return chain;
    };
  }
  chain.then = (resolve: (value: Result) => unknown) => resolve(results[table]);
  return chain;
}
const from = vi.fn((table: string) => builder(table));

vi.mock("@/lib/supabase/server", () => ({ createServerSupabase: async () => ({ from }) }));

import { listInstallations } from "./list";

const A = "0b6ac2f4-3b7e-4d7c-8d2c-5a1f0e7b9c11";
const B = "1c7bd3a5-4c8f-4e8d-9e3d-6b2a1f8c0d22";

const installation = (id: string, overrides: Record<string, unknown> = {}) => ({
  id,
  name: `Server ${id.slice(0, 2)}`,
  state: "connected",
  last_seen_at: "2026-11-05T11:59:30.000Z",
  applied_version: 4,
  agent_version: "0.3.1",
  archived_at: null,
  ...overrides,
});

beforeEach(() => {
  calls.length = 0;
  from.mockClear();
  results.installations = { data: [], error: null };
  results.settings_versions = { data: [], error: null };
});

describe("listInstallations", () => {
  it("lists installations newest first, with the newest saved settings version of each", async () => {
    results.installations = { data: [installation(A), installation(B)], error: null };
    results.settings_versions = {
      data: [
        { installation_id: A, version: 5 },
        { installation_id: A, version: 4 },
        { installation_id: B, version: 2 },
      ],
      error: null,
    };

    const rows = await listInstallations();

    expect(rows.map((row) => [row.id, row.desired_version])).toEqual([
      [A, 5],
      [B, 2],
    ]);
    expect(
      calls.find((call) => call.table === "installations" && call.method === "order")?.args,
    ).toEqual(["created_at", { ascending: false }]);
  });

  it("takes the highest version whatever order the rows arrive in", async () => {
    results.installations = { data: [installation(A)], error: null };
    results.settings_versions = {
      data: [
        { installation_id: A, version: 2 },
        { installation_id: A, version: 7 },
        { installation_id: A, version: 3 },
      ],
      error: null,
    };
    expect((await listInstallations())[0].desired_version).toBe(7);
  });

  it("gives null for an installation with no saved settings", async () => {
    results.installations = { data: [installation(A, { applied_version: null })], error: null };
    const [row] = await listInstallations();
    expect(row.desired_version).toBeNull();
    expect(row.applied_version).toBeNull();
  });

  it("asks only for the versions of the installations it listed", async () => {
    results.installations = { data: [installation(A), installation(B)], error: null };
    await listInstallations();
    const inCall = calls.find((call) => call.table === "settings_versions" && call.method === "in");
    expect(inCall?.args).toEqual(["installation_id", [A, B]]);
  });

  it("does not query settings at all when there are no installations", async () => {
    await expect(listInstallations()).resolves.toEqual([]);
    expect(from).not.toHaveBeenCalledWith("settings_versions");
  });

  it("only selects columns the page shows (never tokens, credentials or settings content)", async () => {
    results.installations = { data: [installation(A)], error: null };
    await listInstallations();
    const select = calls.find((call) => call.table === "installations" && call.method === "select");
    expect(select?.args[0]).toBe(
      "id, name, state, last_seen_at, applied_version, agent_version, archived_at",
    );
    const versions = calls.find(
      (call) => call.table === "settings_versions" && call.method === "select",
    );
    expect(versions?.args[0]).toBe("installation_id, version");
  });

  it("says which are archived, for the page to hide them", async () => {
    const archivedAt = "2026-12-29T10:00:00+00:00";
    results.installations = {
      data: [installation(A), installation(B, { archived_at: archivedAt })],
      error: null,
    };
    expect((await listInstallations()).map((row) => [row.id, row.archived_at])).toEqual([
      [A, null],
      [B, archivedAt],
    ]);
  });

  it("throws rather than showing an empty list when a query fails", async () => {
    results.installations = { data: null, error: { message: "boom" } };
    await expect(listInstallations()).rejects.toThrow("Could not load installations.");

    results.installations = { data: [installation(A)], error: null };
    results.settings_versions = { data: null, error: { message: "boom" } };
    await expect(listInstallations()).rejects.toThrow("Could not load installations.");
  });

  it("throws on a row it does not understand, such as a state the database never stores", async () => {
    results.installations = { data: [installation(A, { state: "offline" })], error: null };
    await expect(listInstallations()).rejects.toThrow("Could not load installations.");
  });
});
