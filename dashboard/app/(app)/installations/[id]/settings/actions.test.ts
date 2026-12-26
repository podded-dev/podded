import { beforeEach, describe, expect, it, vi } from "vitest";

const getUser = vi.fn();
vi.mock("@/lib/supabase/server", () => ({
  createServerSupabase: async () => ({ auth: { getUser: () => getUser() } }),
}));

const revalidatePath = vi.fn();
vi.mock("next/cache", () => ({ revalidatePath: (path: string) => revalidatePath(path) }));

const { save, SettingsError } = vi.hoisted(() => ({
  save: vi.fn(),
  SettingsError: class SettingsError extends Error {
    constructor(readonly code: string) {
      super(`refused: ${code}`);
    }
  },
}));
vi.mock("@/lib/server/settings", () => ({
  SettingsError,
  saveSettings: (input: unknown) => save(input),
}));

import { saveSettings } from "./actions";

const USER = "1c7bd3a5-4c8f-4e8d-9e3d-6b2a1f8c0d22";
const INSTALLATION = "2d8ce4b6-5d9a-4f9e-8f4e-7c3b2a9d1e33";
const SETTINGS = { models: {}, groups: [] };

beforeEach(() => {
  getUser.mockReset();
  save.mockReset();
  revalidatePath.mockReset();
  vi.spyOn(console, "error").mockImplementation(() => {});
  getUser.mockResolvedValue({ data: { user: { id: USER } } });
});

describe("saveSettings action", () => {
  it("saves as the logged-in user and refreshes the pages that show the version", async () => {
    save.mockResolvedValue({ version: 4 });
    await expect(saveSettings(INSTALLATION, 3, SETTINGS)).resolves.toEqual({
      status: "ok",
      version: 4,
    });
    expect(save).toHaveBeenCalledWith({
      userId: USER,
      installationId: INSTALLATION,
      baseVersion: 3,
      settings: SETTINGS,
    });
    expect(revalidatePath).toHaveBeenCalledWith("/installations");
    expect(revalidatePath).toHaveBeenCalledWith(`/installations/${INSTALLATION}/settings`);
    expect(revalidatePath).toHaveBeenCalledWith(`/installations/${INSTALLATION}/roles`);
  });

  it("asks the user to sign in again when the session has ended", async () => {
    getUser.mockResolvedValue({ data: { user: null } });
    await expect(saveSettings(INSTALLATION, 3, SETTINGS)).resolves.toEqual({
      status: "error",
      message: "Your session has ended. Sign in again.",
    });
    expect(save).not.toHaveBeenCalled();
  });

  it("shows the message of a refusal it chose to explain", async () => {
    save.mockRejectedValue(new SettingsError("unchanged"));
    await expect(saveSettings(INSTALLATION, 3, SETTINGS)).resolves.toEqual({
      status: "error",
      message: "refused: unchanged",
    });
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("hides the details of any other failure", async () => {
    save.mockRejectedValue(new Error("connect ECONNREFUSED 10.0.0.1:5432"));
    await expect(saveSettings(INSTALLATION, 3, SETTINGS)).resolves.toEqual({
      status: "error",
      message: "Something went wrong. Try again.",
    });
  });
});
