import { beforeEach, describe, expect, it, vi } from "vitest";

const exchangeCodeForSession = vi.fn();
let googleFlow = false;
vi.mock("next/headers", () => ({
  cookies: async () => ({ has: (name: string) => name === "podded_google_flow" && googleFlow }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createServerSupabase: async () => ({ auth: { exchangeCodeForSession } }),
}));

import { GET } from "./route";

function call(query: string) {
  return GET(new Request(`http://localhost:3000/auth/callback${query}`));
}

describe("GET /auth/callback", () => {
  beforeEach(() => {
    exchangeCodeForSession.mockReset();
    googleFlow = false;
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:54321");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon");
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://dashboard.example.test");
  });

  it("exchanges the code and redirects to / (using the configured site URL)", async () => {
    exchangeCodeForSession.mockResolvedValue({ error: null });
    const response = await call("?code=abc");
    expect(exchangeCodeForSession).toHaveBeenCalledWith("abc");
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("https://dashboard.example.test/");
  });

  it("follows a safe next path (the password reset link)", async () => {
    exchangeCodeForSession.mockResolvedValue({ error: null });
    const response = await call("?code=abc&next=/reset-password");
    expect(response.headers.get("location")).toBe("https://dashboard.example.test/reset-password");
  });

  it("ignores an unsafe next path", async () => {
    exchangeCodeForSession.mockResolvedValue({ error: null });
    const response = await call("?code=abc&next=//evil.example");
    expect(response.headers.get("location")).toBe("https://dashboard.example.test/");
  });

  it("sends the visitor to /login with an error when the code is rejected", async () => {
    exchangeCodeForSession.mockResolvedValue({ error: { message: "expired" } });
    const response = await call("?code=old");
    expect(response.headers.get("location")).toBe(
      "https://dashboard.example.test/login?error=invalid_link",
    );
  });

  it("sends the visitor to /login with an error when there is no code", async () => {
    const response = await call("");
    expect(exchangeCodeForSession).not.toHaveBeenCalled();
    expect(response.headers.get("location")).toBe(
      "https://dashboard.example.test/login?error=invalid_link",
    );
  });

  it("treats an error reported by Supabase in the link as an invalid link", async () => {
    const response = await call("?error=access_denied&error_description=Email+link+is+invalid");
    expect(response.headers.get("location")).toContain("/login?error=invalid_link");
  });

  it("does not leak details when the exchange throws", async () => {
    exchangeCodeForSession.mockRejectedValue(new Error("connect ECONNREFUSED 10.0.0.5:5432"));
    const response = await call("?code=abc");
    expect(response.headers.get("location")).toBe(
      "https://dashboard.example.test/login?error=invalid_link",
    );
  });

  describe("after Continue with Google", () => {
    beforeEach(() => {
      googleFlow = true;
    });

    it("completes the sign-in like an email one: same destination, flag cleared", async () => {
      exchangeCodeForSession.mockResolvedValue({ error: null });
      const response = await call("?code=abc");
      expect(exchangeCodeForSession).toHaveBeenCalledWith("abc");
      // "/" sends a returning user to /installations and a new one to /onboarding (app layout).
      expect(response.headers.get("location")).toBe("https://dashboard.example.test/");
      expect(response.headers.get("set-cookie")).toMatch(/podded_google_flow=;/);
    });

    it("keeps the safe next path rule", async () => {
      exchangeCodeForSession.mockResolvedValue({ error: null });
      const response = await call("?code=abc&next=//evil.example");
      expect(response.headers.get("location")).toBe("https://dashboard.example.test/");
    });

    it("says it was cancelled when the visitor refuses at Google, and stays logged out", async () => {
      const response = await call("?error=access_denied&error_description=User+denied");
      expect(exchangeCodeForSession).not.toHaveBeenCalled();
      expect(response.headers.get("location")).toBe(
        "https://dashboard.example.test/login?error=google_cancelled",
      );
    });

    it("says Google sign-in failed when Google or Supabase reports another error", async () => {
      const response = await call("?error=server_error&error_description=boom");
      expect(response.headers.get("location")).toBe(
        "https://dashboard.example.test/login?error=google_failed",
      );
    });

    it("says it failed when the code is rejected or the exchange throws", async () => {
      exchangeCodeForSession.mockResolvedValueOnce({ error: { message: "bad" } });
      expect((await call("?code=x")).headers.get("location")).toContain("error=google_failed");
      exchangeCodeForSession.mockRejectedValueOnce(new Error("down"));
      expect((await call("?code=x")).headers.get("location")).toContain("error=google_failed");
    });
  });
});
