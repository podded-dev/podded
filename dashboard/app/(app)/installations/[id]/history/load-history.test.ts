import { beforeEach, describe, expect, it, vi } from "vitest";

type Result = { data: unknown; error: unknown };
const state: { installation: Result; versions: Result } = {
  installation: { data: null, error: null },
  versions: { data: [], error: null },
};

function builder(table: string) {
  const chain: Record<string, unknown> = {};
  for (const method of ["select", "eq", "order"]) chain[method] = () => chain;
  chain.maybeSingle = async () => state.installation;
  chain.then = (resolve: (value: Result) => unknown) =>
    resolve(table === "settings_versions" ? state.versions : state.installation);
  return chain;
}
vi.mock("@/lib/supabase/server", () => ({
  createServerSupabase: async () => ({ from: (table: string) => builder(table) }),
}));

const getAuthorEmails = vi.fn();
vi.mock("@/lib/server/author-emails", () => ({
  getAuthorEmails: (orgId: string, ids: string[]) => getAuthorEmails(orgId, ids),
}));

import { loadHistory } from "./load-history";

const ORG = "0b6ac2f4-3b7e-4d7c-8d2c-5a1f0e7b9c11";
const INSTALLATION = "2d8ce4b6-5d9a-4f9e-8f4e-7c3b2a9d1e33";
const ANA = "1c7bd3a5-4c8f-4e8d-9e3d-6b2a1f8c0d22";

beforeEach(() => {
  getAuthorEmails.mockReset();
  getAuthorEmails.mockResolvedValue(new Map([[ANA, "ana@example.com"]]));
  state.installation = {
    data: { id: INSTALLATION, name: "Server 1", org_id: ORG, mode: null, last_seen_at: null },
    error: null,
  };
  state.versions = {
    data: [
      { version: 1, settings: { a: 1 }, created_at: "2026-11-01T10:00:00+00:00", created_by: ANA },
      { version: 2, settings: { a: 2 }, created_at: "2026-11-02T10:00:00+00:00", created_by: null },
    ],
    error: null,
  };
});

describe("loadHistory", () => {
  it("returns the installation and its versions with the author's email", async () => {
    await expect(loadHistory(INSTALLATION)).resolves.toEqual({
      installation: { id: INSTALLATION, name: "Server 1", mode: null },
      versions: [
        {
          version: 1,
          settings: { a: 1 },
          createdAt: "2026-11-01T10:00:00+00:00",
          author: "ana@example.com",
        },
        { version: 2, settings: { a: 2 }, createdAt: "2026-11-02T10:00:00+00:00", author: null },
      ],
    });
    expect(getAuthorEmails).toHaveBeenCalledWith(ORG, [ANA]);
  });

  it("is null for an id that is not a uuid, and for an installation the user cannot see", async () => {
    await expect(loadHistory("nope")).resolves.toBeNull();
    state.installation = { data: null, error: null };
    await expect(loadHistory(INSTALLATION)).resolves.toBeNull();
  });

  it("throws when a query fails or a row is unreadable: an empty history would look real", async () => {
    state.versions = { data: null, error: { message: "boom" } };
    await expect(loadHistory(INSTALLATION)).rejects.toThrow("Could not load the history.");
    state.versions = { data: [{ version: "x" }], error: null };
    await expect(loadHistory(INSTALLATION)).rejects.toThrow("Could not load the history.");
    state.installation = { data: null, error: { message: "boom" } };
    await expect(loadHistory(INSTALLATION)).rejects.toThrow("Could not load the history.");
  });
});
