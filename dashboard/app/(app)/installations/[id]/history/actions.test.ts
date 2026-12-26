import { beforeEach, describe, expect, it, vi } from "vitest";

const getUser = vi.fn();
vi.mock("@/lib/supabase/server", () => ({
  createServerSupabase: async () => ({ auth: { getUser: () => getUser() } }),
}));

const revalidatePath = vi.fn();
vi.mock("next/cache", () => ({ revalidatePath: (path: string) => revalidatePath(path) }));

const { restore, SettingsError } = vi.hoisted(() => ({
  restore: vi.fn(),
  SettingsError: class SettingsError extends Error {
    constructor(readonly code: string) {
      super(`refused: ${code}`);
    }
  },
}));
vi.mock("@/lib/server/settings", () => ({
  SettingsError,
  restoreSettings: (input: unknown) => restore(input),
}));

import { restoreSettings } from "./actions";

const USER = "1c7bd3a5-4c8f-4e8d-9e3d-6b2a1f8c0d22";
const INSTALLATION = "2d8ce4b6-5d9a-4f9e-8f4e-7c3b2a9d1e33";

beforeEach(() => {
  getUser.mockReset();
  restore.mockReset();
  revalidatePath.mockReset();
  vi.spyOn(console, "error").mockImplementation(() => {});
  getUser.mockResolvedValue({ data: { user: { id: USER } } });
});

describe("restoreSettings action", () => {
  it("restores as the logged-in user and refreshes every page that shows versions", async () => {
    restore.mockResolvedValue({ version: 5 });
    await expect(restoreSettings(INSTALLATION, 2, 4)).resolves.toEqual({
      status: "ok",
      version: 5,
    });
    expect(restore).toHaveBeenCalledWith({
      userId: USER,
      installationId: INSTALLATION,
      version: 2,
      baseVersion: 4,
    });
    expect(revalidatePath).toHaveBeenCalledWith("/installations");
    expect(revalidatePath).toHaveBeenCalledWith(`/installations/${INSTALLATION}/settings`);
    expect(revalidatePath).toHaveBeenCalledWith(`/installations/${INSTALLATION}/roles`);
    expect(revalidatePath).toHaveBeenCalledWith(`/installations/${INSTALLATION}/history`);
  });

  it("asks the user to sign in again when the session has ended", async () => {
    getUser.mockResolvedValue({ data: { user: null } });
    await expect(restoreSettings(INSTALLATION, 2, 4)).resolves.toEqual({
      status: "error",
      message: "Your session has ended. Sign in again.",
    });
    expect(restore).not.toHaveBeenCalled();
  });

  it("shows the message of a refusal it chose to explain", async () => {
    restore.mockRejectedValue(new SettingsError("conflict"));
    await expect(restoreSettings(INSTALLATION, 2, 4)).resolves.toEqual({
      status: "error",
      message: "refused: conflict",
    });
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("refreshes the pages when only the audit entry failed, because the version was saved", async () => {
    restore.mockRejectedValue(new SettingsError("audit_failed"));
    await restoreSettings(INSTALLATION, 2, 4);
    expect(revalidatePath).toHaveBeenCalledWith(`/installations/${INSTALLATION}/history`);
  });

  it("hides the details of any other failure", async () => {
    restore.mockRejectedValue(new Error("connect ECONNREFUSED 10.0.0.1:5432"));
    await expect(restoreSettings(INSTALLATION, 2, 4)).resolves.toEqual({
      status: "error",
      message: "Something went wrong. Try again.",
    });
  });
});
