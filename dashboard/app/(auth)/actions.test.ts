import { beforeEach, describe, expect, it, vi } from "vitest";

const signInWithPassword = vi.fn();
const signUp = vi.fn();
const resetPasswordForEmail = vi.fn();
const updateUser = vi.fn();
const signInWithOAuth = vi.fn();
const setCookie = vi.fn();
const redirect = vi.fn((to: string): never => {
  throw new Error(`NEXT_REDIRECT:${to}`);
});

vi.mock("@/lib/supabase/server", () => ({
  createServerSupabase: async () => ({
    auth: { signInWithPassword, signUp, resetPasswordForEmail, updateUser, signInWithOAuth },
  }),
}));
vi.mock("next/headers", () => ({ cookies: async () => ({ set: setCookie }) }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => redirect(to) }));

import { forgotPassword, login, resetPassword, signInWithGoogle, signup } from "./actions";
import { initialFormState, messages } from "./form-state";

function form(fields: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
}

const ok = { data: {}, error: null };
const authError = (code: string, status = 400) => ({
  data: {},
  error: { code, status, message: "x", name: "AuthApiError" },
});
const networkError = {
  data: {},
  error: {
    name: "AuthRetryableFetchError",
    status: 0,
    message: "fetch failed",
    __isAuthError: true,
  },
};

beforeEach(() => {
  for (const fn of [
    signInWithPassword,
    signUp,
    resetPasswordForEmail,
    updateUser,
    signInWithOAuth,
    setCookie,
    redirect,
  ])
    fn.mockClear();
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:54321");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon");
  vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://dashboard.example.test");
});

describe("login", () => {
  it("shows field errors and does not call Supabase when the input is invalid", async () => {
    const state = await login(initialFormState, form({ email: "nope", password: "" }));
    expect(state.status).toBe("error");
    expect(state.fieldErrors).toEqual({
      email: ["Enter a valid email address."],
      password: ["Enter your password."],
    });
    expect(state.values).toEqual({ email: "nope" });
    expect(signInWithPassword).not.toHaveBeenCalled();
  });

  it("logs in and redirects to /installations", async () => {
    signInWithPassword.mockResolvedValue(ok);
    await expect(
      login(initialFormState, form({ email: " Ana@Example.com", password: "pw" })),
    ).rejects.toThrow("NEXT_REDIRECT:/installations");
    expect(signInWithPassword).toHaveBeenCalledWith({ email: "ana@example.com", password: "pw" });
  });

  it("gives one message for a wrong password and an unknown email", async () => {
    signInWithPassword.mockResolvedValue(authError("invalid_credentials"));
    const state = await login(initialFormState, form({ email: "a@b.co", password: "wrong" }));
    expect(state).toEqual({
      status: "error",
      message: messages.loginFailed,
      values: { email: "a@b.co" },
    });
  });

  it("asks to confirm the email when it is not confirmed", async () => {
    signInWithPassword.mockResolvedValue(authError("email_not_confirmed"));
    const state = await login(initialFormState, form({ email: "a@b.co", password: "pw" }));
    expect(state.message).toBe(messages.emailNotConfirmed);
  });

  it("reports rate limiting", async () => {
    signInWithPassword.mockResolvedValue(authError("over_request_rate_limit", 429));
    const state = await login(initialFormState, form({ email: "a@b.co", password: "pw" }));
    expect(state.message).toBe(messages.rateLimited);
  });

  it("does not blame the password when Supabase is unreachable", async () => {
    signInWithPassword.mockResolvedValue(networkError);
    const state = await login(initialFormState, form({ email: "a@b.co", password: "pw" }));
    expect(state.message).toBe(messages.unavailable);
  });

  it("survives a thrown error without leaking it", async () => {
    signInWithPassword.mockRejectedValue(new Error("connect ECONNREFUSED 10.0.0.5"));
    const state = await login(initialFormState, form({ email: "a@b.co", password: "pw" }));
    expect(state.message).toBe(messages.unavailable);
    expect(JSON.stringify(state)).not.toContain("10.0.0.5");
  });

  it("never sends the password back to the page", async () => {
    signInWithPassword.mockResolvedValue(authError("invalid_credentials"));
    const state = await login(
      initialFormState,
      form({ email: "a@b.co", password: "hunter2hunter2" }),
    );
    expect(JSON.stringify(state)).not.toContain("hunter2");
  });
});

describe("signup", () => {
  const valid = { email: "a@b.co", password: "correct horse", confirmPassword: "correct horse" };

  it("shows field errors and does not call Supabase when the input is invalid", async () => {
    const state = await signup(initialFormState, form({ ...valid, confirmPassword: "other" }));
    expect(state.fieldErrors?.confirmPassword).toEqual(["The passwords do not match."]);
    expect(signUp).not.toHaveBeenCalled();
  });

  it("creates the account and asks to check the inbox", async () => {
    signUp.mockResolvedValue({ data: { user: {}, session: null }, error: null });
    const state = await signup(initialFormState, form(valid));
    expect(state).toEqual({ status: "success", message: messages.signupCheckEmail });
    expect(signUp).toHaveBeenCalledWith({
      email: "a@b.co",
      password: "correct horse",
      options: { emailRedirectTo: "https://dashboard.example.test/auth/callback" },
    });
  });

  it("redirects to /installations when Supabase signs the user in straight away (no email confirmation)", async () => {
    signUp.mockResolvedValue({ data: { user: {}, session: {} }, error: null });
    await expect(signup(initialFormState, form(valid))).rejects.toThrow(
      "NEXT_REDIRECT:/installations",
    );
  });

  it("gives the same answer for an email that already has an account", async () => {
    signUp.mockResolvedValue(authError("user_already_exists", 422));
    const state = await signup(initialFormState, form(valid));
    expect(state).toEqual({ status: "success", message: messages.signupCheckEmail });
  });

  it("reports a password Supabase finds too weak", async () => {
    signUp.mockResolvedValue(authError("weak_password", 422));
    const state = await signup(initialFormState, form(valid));
    expect(state.status).toBe("error");
    expect(state.fieldErrors?.password).toEqual([messages.weakPassword]);
  });

  it("reports rate limiting and outages", async () => {
    signUp.mockResolvedValue(authError("over_email_send_rate_limit", 429));
    expect((await signup(initialFormState, form(valid))).message).toBe(messages.rateLimited);
    signUp.mockResolvedValue(networkError);
    expect((await signup(initialFormState, form(valid))).message).toBe(messages.unavailable);
  });
});

describe("forgotPassword", () => {
  it("rejects a malformed email without calling Supabase", async () => {
    const state = await forgotPassword(initialFormState, form({ email: "nope" }));
    expect(state.fieldErrors?.email).toEqual(["Enter a valid email address."]);
    expect(resetPasswordForEmail).not.toHaveBeenCalled();
  });

  it("sends the reset link to land on the reset page", async () => {
    resetPasswordForEmail.mockResolvedValue(ok);
    await forgotPassword(initialFormState, form({ email: "a@b.co" }));
    expect(resetPasswordForEmail).toHaveBeenCalledWith("a@b.co", {
      redirectTo: "https://dashboard.example.test/auth/callback?next=/reset-password",
    });
  });

  it("returns the same message whether or not the email has an account", async () => {
    resetPasswordForEmail.mockResolvedValue(ok);
    const known = await forgotPassword(initialFormState, form({ email: "known@b.co" }));
    resetPasswordForEmail.mockResolvedValue(authError("user_not_found", 404));
    const unknown = await forgotPassword(initialFormState, form({ email: "unknown@b.co" }));
    expect(known).toEqual({ status: "success", message: messages.forgotPasswordSent });
    expect(unknown).toEqual(known);
  });

  it("hides the per-user email throttle, which only exists for real accounts", async () => {
    resetPasswordForEmail.mockResolvedValue(authError("over_email_send_rate_limit", 429));
    const state = await forgotPassword(initialFormState, form({ email: "a@b.co" }));
    expect(state).toEqual({ status: "success", message: messages.forgotPasswordSent });
  });

  it("only reports an error for problems that do not depend on the email", async () => {
    resetPasswordForEmail.mockResolvedValue(authError("over_request_rate_limit", 429));
    expect((await forgotPassword(initialFormState, form({ email: "a@b.co" }))).message).toBe(
      messages.rateLimited,
    );
    resetPasswordForEmail.mockResolvedValue(networkError);
    expect((await forgotPassword(initialFormState, form({ email: "a@b.co" }))).message).toBe(
      messages.unavailable,
    );
  });
});

describe("resetPassword", () => {
  const valid = { password: "a brand new one", confirmPassword: "a brand new one" };

  it("shows field errors and does not call Supabase when the input is invalid", async () => {
    const state = await resetPassword(
      initialFormState,
      form({ password: "short", confirmPassword: "short" }),
    );
    expect(state.fieldErrors?.password).toEqual(["Use at least 8 characters."]);
    expect(updateUser).not.toHaveBeenCalled();
  });

  it("sets the new password and redirects to /installations", async () => {
    updateUser.mockResolvedValue(ok);
    await expect(resetPassword(initialFormState, form(valid))).rejects.toThrow(
      "NEXT_REDIRECT:/installations",
    );
    expect(updateUser).toHaveBeenCalledWith({ password: "a brand new one" });
  });

  it("explains an expired link", async () => {
    updateUser.mockResolvedValue(authError("session_not_found", 401));
    expect((await resetPassword(initialFormState, form(valid))).message).toBe(
      messages.resetLinkExpired,
    );
  });

  it("explains when the password is unchanged", async () => {
    updateUser.mockResolvedValue(authError("same_password", 422));
    expect((await resetPassword(initialFormState, form(valid))).fieldErrors?.password).toEqual([
      messages.samePassword,
    ]);
  });

  it("reports a weak password and an outage", async () => {
    updateUser.mockResolvedValue(authError("weak_password", 422));
    expect((await resetPassword(initialFormState, form(valid))).fieldErrors?.password).toEqual([
      messages.weakPassword,
    ]);
    updateUser.mockResolvedValue(networkError);
    expect((await resetPassword(initialFormState, form(valid))).message).toBe(messages.unavailable);
  });
});

describe("signInWithGoogle", () => {
  it("starts Google sign-in through Supabase, returning to /auth/callback, and goes to Google", async () => {
    signInWithOAuth.mockResolvedValue({
      data: { url: "https://accounts.google.test/auth" },
      error: null,
    });
    await expect(signInWithGoogle()).rejects.toThrow(
      "NEXT_REDIRECT:https://accounts.google.test/auth",
    );
    expect(signInWithOAuth).toHaveBeenCalledWith({
      provider: "google",
      options: {
        redirectTo: "https://dashboard.example.test/auth/callback",
        skipBrowserRedirect: true,
      },
    });
    expect(setCookie).toHaveBeenCalledWith(
      "podded_google_flow",
      "1",
      expect.objectContaining({ httpOnly: true, path: "/auth/callback" }),
    );
  });

  it.each([
    [
      "Supabase refuses",
      () => signInWithOAuth.mockResolvedValue({ data: {}, error: { message: "x" } }),
    ],
    ["Supabase is unreachable", () => signInWithOAuth.mockRejectedValue(new Error("fetch failed"))],
  ])("stays logged out with a plain error on the login page when %s", async (_why, arrange) => {
    arrange();
    await expect(signInWithGoogle()).rejects.toThrow("NEXT_REDIRECT:/login?error=google_failed");
    expect(setCookie).not.toHaveBeenCalled();
  });
});
