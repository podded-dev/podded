import { beforeEach, describe, expect, it, vi } from "vitest";

type Result = { data: unknown; error: unknown };
let answer: Result;
const rpc = vi.fn(async (name: string, args: unknown): Promise<Result> => {
  void name;
  void args;
  return answer;
});
vi.mock("./admin-client", () => ({ createAdminClient: () => ({ rpc }) }));

import { archiveInstallation, restoreInstallation } from "./archive";

const USER = "1c7bd3a5-4c8f-4e8d-9e3d-6b2a1f8c0d22";
const INSTALLATION = "2d8ce4b6-5d9a-4f9e-8f4e-7c3b2a9d1e33";
const input = { userId: USER, installationId: INSTALLATION };

beforeEach(() => rpc.mockClear());

describe.each([
  ["archiveInstallation", archiveInstallation, "archive_installation", "archived"],
  ["restoreInstallation", restoreInstallation, "restore_installation", "restored"],
])("%s", (_name, act, fn, done) => {
  it("asks the database, which checks the user's role, and accepts its yes", async () => {
    answer = { data: done, error: null };
    await expect(act(input)).resolves.toBeUndefined();
    expect(rpc).toHaveBeenCalledExactlyOnceWith(fn, {
      p_installation_id: INSTALLATION,
      p_user_id: USER,
    });
  });

  it("is done when it already was (a second click, another admin)", async () => {
    answer = { data: "unchanged", error: null };
    await expect(act(input)).resolves.toBeUndefined();
  });

  it("refuses someone who is not an owner or admin", async () => {
    answer = { data: "forbidden", error: null };
    await expect(act(input)).rejects.toMatchObject({
      code: "forbidden",
      message: "You are not allowed to do that.",
    });
  });

  it("refuses an id that is not a UUID without asking the database", async () => {
    await expect(act({ userId: USER, installationId: "abc" })).rejects.toMatchObject({
      code: "forbidden",
    });
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each([
    ["the call fails", { data: null, error: { message: "db down" } }],
    ["the answer is not one it knows", { data: true, error: null }],
  ])("throws, without the database's words, when %s", async (_what, result) => {
    answer = result;
    await expect(act(input)).rejects.toThrow(/^Could not (archive|restore) the installation\.$/);
  });
});

it("says to revoke an installation first when it is not revoked", async () => {
  answer = { data: "not_revoked", error: null };
  await expect(archiveInstallation(input)).rejects.toMatchObject({
    code: "not_revoked",
    message: "Revoke this installation's access before archiving it.",
  });
});
