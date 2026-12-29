import { beforeEach, describe, expect, it, vi } from "vitest";

const getUser = vi.fn();
vi.mock("@/lib/supabase/server", () => ({
  createServerSupabase: async () => ({ auth: { getUser: () => getUser() } }),
}));

const revalidatePath = vi.fn();
vi.mock("next/cache", () => ({ revalidatePath: (path: string) => revalidatePath(path) }));

const { create, revoke, archive, restore, ArchiveError, EnrollmentError } = vi.hoisted(() => ({
  create: vi.fn(),
  revoke: vi.fn(),
  archive: vi.fn(),
  restore: vi.fn(),
  ArchiveError: class ArchiveError extends Error {
    constructor(readonly code: string) {
      super(`refused: ${code}`);
    }
  },
  EnrollmentError: class EnrollmentError extends Error {
    constructor(readonly code: string) {
      super(`refused: ${code}`);
    }
  },
}));
vi.mock("@/lib/server/enrollment", () => ({
  EnrollmentError,
  createInstallation: (input: unknown) => create(input),
  revokeInstallation: (input: unknown) => revoke(input),
}));

vi.mock("@/lib/server/archive", () => ({
  ArchiveError,
  archiveInstallation: (input: unknown) => archive(input),
  restoreInstallation: (input: unknown) => restore(input),
}));

import {
  archiveInstallation,
  createInstallation,
  restoreInstallation,
  revokeInstallation,
} from "./actions";

const ORG = "0b6ac2f4-3b7e-4d7c-8d2c-5a1f0e7b9c11";
const USER = "1c7bd3a5-4c8f-4e8d-9e3d-6b2a1f8c0d22";
const INSTALLATION = "2d8ce4b6-5d9a-4f9e-8f4e-7c3b2a9d1e33";

beforeEach(() => {
  getUser.mockReset();
  create.mockReset();
  revoke.mockReset();
  archive.mockReset();
  restore.mockReset();
  revalidatePath.mockReset();
  vi.spyOn(console, "error").mockImplementation(() => {});
  getUser.mockResolvedValue({ data: { user: { id: USER } } });
});

describe("createInstallation action", () => {
  it("creates as the logged-in user and returns the token, refreshing the list", async () => {
    create.mockResolvedValue({
      installationId: INSTALLATION,
      token: "enr_abc",
      expiresAt: "2026-11-06T22:00:00+00:00",
    });
    await expect(createInstallation(ORG, "Server 1")).resolves.toEqual({
      status: "ok",
      installationId: INSTALLATION,
      token: "enr_abc",
      expiresAt: "2026-11-06T22:00:00+00:00",
    });
    expect(create).toHaveBeenCalledWith({ userId: USER, orgId: ORG, name: "Server 1" });
    expect(revalidatePath).toHaveBeenCalledWith("/installations");
  });

  it("takes the user from the verified session, never from an argument", async () => {
    create.mockResolvedValue({ installationId: INSTALLATION, token: "t", expiresAt: "x" });
    // @ts-expect-error a third argument is not part of the action
    await createInstallation(ORG, "Server 1", "someone-else");
    expect(create.mock.calls[0][0].userId).toBe(USER);
  });

  it("without a session, refuses and does nothing", async () => {
    getUser.mockResolvedValue({ data: { user: null } });
    const result = await createInstallation(ORG, "Server 1");
    expect(result).toEqual({ status: "error", message: "Your session has ended. Sign in again." });
    expect(create).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("passes a refusal's own message through", async () => {
    create.mockRejectedValue(new EnrollmentError("forbidden"));
    await expect(createInstallation(ORG, "Server 1")).resolves.toEqual({
      status: "error",
      message: "refused: forbidden",
    });
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("hides anything else behind a generic message, and does not log a token", async () => {
    const token = "enr_" + "A".repeat(43);
    create.mockRejectedValue(new Error(`db exploded for ${token}`));
    const result = await createInstallation(ORG, "Server 1");
    expect(result).toEqual({ status: "error", message: "Something went wrong. Try again." });
    // An Error stringifies to {}, so read what was logged the way a log line would show it.
    const logged = vi
      .mocked(console.error)
      .mock.calls.flat()
      .map((arg) => (arg instanceof Error ? arg.message : JSON.stringify(arg)))
      .join(" ");
    expect(logged).toContain("createInstallation failed");
    expect(logged).not.toContain("A".repeat(43));
  });

  it("answers an error, not an exception, when the session lookup itself fails", async () => {
    getUser.mockRejectedValue(new Error("network"));
    await expect(createInstallation(ORG, "Server 1")).resolves.toMatchObject({ status: "error" });
  });
});

describe("revokeInstallation action", () => {
  it("revokes as the logged-in user and refreshes the list", async () => {
    revoke.mockResolvedValue(undefined);
    await expect(revokeInstallation(INSTALLATION)).resolves.toEqual({ status: "ok" });
    expect(revoke).toHaveBeenCalledWith({ userId: USER, installationId: INSTALLATION });
    expect(revalidatePath).toHaveBeenCalledWith("/installations");
  });

  it("without a session, refuses and does nothing", async () => {
    getUser.mockResolvedValue({ data: { user: null } });
    await expect(revokeInstallation(INSTALLATION)).resolves.toMatchObject({ status: "error" });
    expect(revoke).not.toHaveBeenCalled();
  });

  it("passes a refusal through and hides other failures", async () => {
    revoke.mockRejectedValueOnce(new EnrollmentError("forbidden"));
    await expect(revokeInstallation(INSTALLATION)).resolves.toEqual({
      status: "error",
      message: "refused: forbidden",
    });
    revoke.mockRejectedValueOnce(new Error("boom"));
    await expect(revokeInstallation(INSTALLATION)).resolves.toEqual({
      status: "error",
      message: "Something went wrong. Try again.",
    });
  });
});

describe.each([
  ["archiveInstallation", archiveInstallation, archive],
  ["restoreInstallation", restoreInstallation, restore],
])("%s action", (name, action, server) => {
  it("acts as the logged-in user, and refreshes the list and the installation's pages", async () => {
    server.mockResolvedValue(undefined);
    await expect(action(INSTALLATION)).resolves.toEqual({ status: "ok" });
    expect(server).toHaveBeenCalledWith({ userId: USER, installationId: INSTALLATION });
    expect(revalidatePath.mock.calls).toEqual([
      ["/installations"],
      [`/installations/${INSTALLATION}`],
    ]);
  });

  it("without a session, refuses and does nothing", async () => {
    getUser.mockResolvedValue({ data: { user: null } });
    await expect(action(INSTALLATION)).resolves.toEqual({
      status: "error",
      message: "Your session has ended. Sign in again.",
    });
    expect(server).not.toHaveBeenCalled();
  });

  it("passes a refusal through and hides other failures", async () => {
    server.mockRejectedValueOnce(new ArchiveError("not_revoked"));
    await expect(action(INSTALLATION)).resolves.toEqual({
      status: "error",
      message: "refused: not_revoked",
    });
    server.mockRejectedValueOnce(new Error("boom"));
    await expect(action(INSTALLATION)).resolves.toEqual({
      status: "error",
      message: "Something went wrong. Try again.",
    });
    expect(revalidatePath).not.toHaveBeenCalled();
    expect(vi.mocked(console.error).mock.calls.at(-1)?.[0]).toBe(`${name} failed:`);
  });
});
