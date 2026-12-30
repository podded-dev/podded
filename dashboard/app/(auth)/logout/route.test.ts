import { beforeEach, describe, expect, it, vi } from "vitest";

const signOut = vi.fn();
vi.mock("@/lib/supabase/server", () => ({
  createServerSupabase: async () => ({ auth: { signOut } }),
}));

import { POST } from "./route";
import * as route from "./route";

describe("POST /logout", () => {
  beforeEach(() => {
    signOut.mockReset();
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:54321");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon");
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://dashboard.example.test");
  });

  it("sends the visitor to the landing page when one is configured", async () => {
    vi.stubEnv("NEXT_PUBLIC_LANDING_URL", "https://podded.dev");
    signOut.mockResolvedValue({ error: null });
    const response = await POST();
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("https://podded.dev/");
  });

  it("signs out and sends the visitor to /login with a 303 when there is no landing page", async () => {
    vi.stubEnv("NEXT_PUBLIC_LANDING_URL", "");
    signOut.mockResolvedValue({ error: null });
    const response = await POST();
    expect(signOut).toHaveBeenCalledOnce();
    expect(signOut).toHaveBeenCalledWith({ scope: "local" }); // other devices stay logged in
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("https://dashboard.example.test/login");
  });

  it("still redirects when Supabase cannot be reached", async () => {
    vi.stubEnv("NEXT_PUBLIC_LANDING_URL", "");
    signOut.mockRejectedValue(new Error("fetch failed"));
    const response = await POST();
    expect(response.headers.get("location")).toBe("https://dashboard.example.test/login");
  });

  it("only answers POST, so loading a URL cannot log anyone out", () => {
    expect(Object.keys(route)).toEqual(["POST"]);
  });
});
