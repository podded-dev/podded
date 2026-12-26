import { beforeEach, describe, expect, it, vi } from "vitest";

type Result = { data: unknown; error: unknown };
const state: { memberships: Result; users: Record<string, Result> } = {
  memberships: { data: [], error: null },
  users: {},
};
const memberLookups: { column: string; value: unknown }[] = [];
const userLookups: string[] = [];

// Like the database: only the rows of `state.memberships` whose user id was asked for come back.
function memberships() {
  let asked: unknown[] | null = null;
  const chain: Record<string, unknown> = {};
  chain.select = () => chain;
  chain.eq = (column: string, value: unknown) => {
    memberLookups.push({ column, value });
    return chain;
  };
  chain.in = (column: string, value: unknown) => {
    memberLookups.push({ column, value });
    asked = value as unknown[];
    return chain;
  };
  chain.then = (resolve: (value: Result) => unknown) => {
    const { data, error } = state.memberships;
    if (!Array.isArray(data) || asked === null) return resolve({ data, error });
    return resolve({ data: data.filter((row) => asked?.includes(row.user_id)), error });
  };
  return chain;
}
vi.mock("./admin-client", () => ({
  createAdminClient: () => ({
    from: () => memberships(),
    auth: {
      admin: {
        getUserById: async (id: string) => {
          userLookups.push(id);
          return state.users[id] ?? { data: { user: null }, error: { message: "not found" } };
        },
      },
    },
  }),
}));

import { getAuthorEmails } from "./author-emails";

const ORG = "0b6ac2f4-3b7e-4d7c-8d2c-5a1f0e7b9c11";
const ANA = "1c7bd3a5-4c8f-4e8d-9e3d-6b2a1f8c0d22";
const BOB = "2d8ce4b6-5d9a-4f9e-8f4e-7c3b2a9d1e33";
const STRANGER = "3e9df5c7-6eab-4aaf-9a5f-8d4c3bae2f44";

beforeEach(() => {
  memberLookups.length = 0;
  userLookups.length = 0;
  // Ana and Bob belong to the organization; the stranger does not.
  state.memberships = { data: [{ user_id: ANA }, { user_id: BOB }], error: null };
  state.users = {
    [ANA]: { data: { user: { id: ANA, email: "ana@example.com" } }, error: null },
    [BOB]: { data: { user: { id: BOB, email: "bob@example.com" } }, error: null },
    [STRANGER]: { data: { user: { id: STRANGER, email: "stranger@example.com" } }, error: null },
  };
});

describe("getAuthorEmails", () => {
  it("gives the email of each author who is a member of the organization", async () => {
    const emails = await getAuthorEmails(ORG, [ANA, BOB]);
    expect(Object.fromEntries(emails)).toEqual({
      [ANA]: "ana@example.com",
      [BOB]: "bob@example.com",
    });
  });

  it("never reveals the email of someone who is not a member of that organization", async () => {
    const emails = await getAuthorEmails(ORG, [ANA, STRANGER]);
    expect([...emails.keys()]).toEqual([ANA]);
    expect(userLookups).not.toContain(STRANGER);
  });

  it("looks each person up once, and not at all when there is nobody to look up", async () => {
    await getAuthorEmails(ORG, [ANA, ANA, BOB, ANA]);
    expect(userLookups.sort()).toEqual([ANA, BOB].sort());

    userLookups.length = 0;
    memberLookups.length = 0;
    expect((await getAuthorEmails(ORG, [])).size).toBe(0);
    expect(userLookups).toEqual([]);
    expect(memberLookups).toEqual([]);
  });

  it("leaves out an author whose account cannot be read, instead of failing the page", async () => {
    state.users[BOB] = { data: { user: null }, error: { message: "boom" } };
    const emails = await getAuthorEmails(ORG, [ANA, BOB]);
    expect([...emails.keys()]).toEqual([ANA]);
  });

  it("fails when membership cannot be checked: a guess could leak an email", async () => {
    state.memberships = { data: null, error: { message: "boom" } };
    await expect(getAuthorEmails(ORG, [ANA])).rejects.toThrow("Could not load the authors.");
  });

  it("ignores ids that are not user ids", async () => {
    await getAuthorEmails(ORG, ["not-a-uuid", ANA]);
    expect(userLookups).toEqual([ANA]);
  });
});
