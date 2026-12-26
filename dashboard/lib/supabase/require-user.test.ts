import { beforeEach, describe, expect, it, vi } from "vitest";

const getUser = vi.fn();
const redirect = vi.fn((to: string): never => {
  throw new Error(`NEXT_REDIRECT:${to}`);
});

vi.mock("./server", () => ({ createServerSupabase: async () => ({ auth: { getUser } }) }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => redirect(to) }));

import { requireUser } from "./require-user";

describe("requireUser", () => {
  beforeEach(() => {
    getUser.mockReset();
    redirect.mockClear();
  });

  it("returns the logged-in user", async () => {
    const user = { id: "u1", email: "a@example.test" };
    getUser.mockResolvedValue({ data: { user }, error: null });
    await expect(requireUser()).resolves.toBe(user);
    expect(redirect).not.toHaveBeenCalled();
  });

  it("redirects to /login when nobody is logged in", async () => {
    getUser.mockResolvedValue({ data: { user: null }, error: null });
    await expect(requireUser()).rejects.toThrow("NEXT_REDIRECT:/login");
  });

  it("redirects to /login when the session cannot be verified", async () => {
    getUser.mockResolvedValue({ data: { user: null }, error: { message: "jwt expired" } });
    await expect(requireUser()).rejects.toThrow("NEXT_REDIRECT:/login");
  });
});
