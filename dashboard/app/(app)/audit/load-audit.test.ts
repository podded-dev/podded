import { beforeEach, describe, expect, it, vi } from "vitest";

type Result = { data: unknown; error: unknown; count: number | null };
const state: { result: Result; calls: [string, unknown[]][]; table: string | null } = {
  result: { data: [], error: null, count: 0 },
  calls: [],
  table: null,
};

function builder() {
  const chain: Record<string, unknown> = {};
  for (const method of ["select", "eq", "order", "range"]) {
    chain[method] = (...args: unknown[]) => {
      state.calls.push([method, args]);
      return chain;
    };
  }
  chain.then = (resolve: (value: Result) => unknown) => resolve(state.result);
  return chain;
}
vi.mock("@/lib/supabase/server", () => ({
  createServerSupabase: async () => ({
    from: (table: string) => {
      state.table = table;
      return builder();
    },
  }),
}));

const getAuthorEmails = vi.fn();
vi.mock("@/lib/server/author-emails", () => ({
  getAuthorEmails: (orgId: string, ids: string[]) => getAuthorEmails(orgId, ids),
}));

import { AUDIT_PAGE_SIZE, loadAudit } from "./load-audit";

const ORG = "0b6ac2f4-3b7e-4d7c-8d2c-5a1f0e7b9c11";
const ANA = "1c7bd3a5-4c8f-4e8d-9e3d-6b2a1f8c0d22";

const row = (id: number, overrides: Record<string, unknown> = {}) => ({
  id,
  actor_user_id: ANA,
  action: "settings.saved",
  details: { name: "Server 1", version: 3 },
  created_at: "2026-11-02T10:00:00+00:00",
  ...overrides,
});

function calls(method: string): unknown[][] {
  return state.calls.filter(([name]) => name === method).map(([, args]) => args);
}

beforeEach(() => {
  state.calls = [];
  state.table = null;
  state.result = { data: [row(2), row(1)], error: null, count: 2 };
  getAuthorEmails.mockReset();
  getAuthorEmails.mockResolvedValue(new Map([[ANA, "ana@example.com"]]));
});

describe("loadAudit", () => {
  it("returns entries in plain words with the actor's email", async () => {
    const page = await loadAudit(ORG, {});
    expect(page.entries).toEqual([
      {
        id: 2,
        actor: "ana@example.com",
        description: 'saved version 3 of the settings of "Server 1"',
        createdAt: "2026-11-02T10:00:00+00:00",
      },
      {
        id: 1,
        actor: "ana@example.com",
        description: 'saved version 3 of the settings of "Server 1"',
        createdAt: "2026-11-02T10:00:00+00:00",
      },
    ]);
    expect(getAuthorEmails.mock.calls.every(([orgId]) => orgId === ORG)).toBe(true);
  });

  it("reads one organization's log, newest first, 50 entries from the first page", async () => {
    await loadAudit(ORG, {});
    expect(state.table).toBe("audit_log");
    expect(calls("eq")).toEqual([["org_id", ORG]]);
    expect(calls("order")).toEqual([
      ["created_at", { ascending: false }],
      ["id", { ascending: false }],
    ]);
    expect(AUDIT_PAGE_SIZE).toBe(50);
    expect(calls("range")).toEqual([[0, 49]]);
  });

  it("reads the requested page", async () => {
    state.result = { data: [row(1)], error: null, count: 120 };
    const page = await loadAudit(ORG, { page: "3" });
    expect(calls("range")).toEqual([[100, 149]]);
    expect(page).toMatchObject({ page: 3, pageCount: 3, total: 120 });
  });

  it("filters by a known action type and reports the filter", async () => {
    const page = await loadAudit(ORG, { action: "installation.revoked" });
    expect(calls("eq")).toContainEqual(["action", "installation.revoked"]);
    expect(page.action).toBe("installation.revoked");
  });

  it("ignores an action type it does not know and a page that is not a positive whole number", async () => {
    for (const bad of ["0", "-2", "1.5", "abc", ""]) {
      state.calls = [];
      const page = await loadAudit(ORG, { action: "drop table", page: bad });
      expect(calls("eq")).toEqual([["org_id", ORG]]);
      expect(calls("range")).toEqual([[0, 49]]);
      expect(page).toMatchObject({ action: null, page: 1 });
    }
  });

  it("has one page when the log is empty", async () => {
    state.result = { data: [], error: null, count: 0 };
    await expect(loadAudit(ORG, {})).resolves.toMatchObject({
      entries: [],
      page: 1,
      pageCount: 1,
      total: 0,
    });
  });

  it("shows an unknown actor (no account, or not a member any more) as null", async () => {
    state.result = { data: [row(1, { actor_user_id: null })], error: null, count: 1 };
    const page = await loadAudit(ORG, {});
    expect(page.entries[0]?.actor).toBeNull();
  });

  it("shows the machine as the actor of what it reported itself", async () => {
    state.result = {
      data: [row(1, { actor_user_id: null, action: "machine_key.reported", details: {} })],
      error: null,
      count: 1,
    };
    const page = await loadAudit(ORG, {});
    expect(page.entries[0]?.actor).toBe("The machine");
  });

  it("throws on a failed or unreadable query rather than showing an empty log", async () => {
    state.result = { data: null, error: { message: "boom" }, count: null };
    await expect(loadAudit(ORG, {})).rejects.toThrow("Could not load the audit log.");
    state.result = { data: [{ id: "nope" }], error: null, count: 1 };
    await expect(loadAudit(ORG, {})).rejects.toThrow("Could not load the audit log.");
    state.result = { data: [], error: null, count: null };
    await expect(loadAudit(ORG, {})).rejects.toThrow("Could not load the audit log.");
  });
});
