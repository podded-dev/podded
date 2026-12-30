import { beforeEach, describe, expect, it, vi } from "vitest";

const getUser = vi.fn();
const updateUser = vi.fn();
const resetPasswordForEmail = vi.fn();
const signOut = vi.fn();
// The separate client that checks the current password.
const signInWithPassword = vi.fn();
const closeCheck = vi.fn();
const createClient = vi.fn();

vi.mock("@/lib/supabase/server", () => ({
  createServerSupabase: async () => ({
    auth: { getUser, updateUser, resetPasswordForEmail, signOut },
  }),
}));
vi.mock("@supabase/supabase-js", async (original) => ({
  ...(await original<typeof import("@supabase/supabase-js")>()),
  createClient: (...args: unknown[]) => {
    createClient(...args);
    return { auth: { signInWithPassword, signOut: closeCheck } };
  },
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`NEXT_REDIRECT:${to}`);
  },
}));

import { initialFormState, messages } from "@/app/(auth)/form-state";

import { changePassword, logOutOtherDevices, sendPasswordLink } from "./actions";

const ok = { data: {}, error: null };
const authError = (code: string, status = 400) => ({
  data: {},
  error: { code, status, message: "x", name: "AuthApiError" },
});

function form(fields: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
}
const valid = {
  currentPassword: "the old one",
  password: "a brand new one",
  confirmPassword: "a brand new one",
};
const change = (fields: Record<string, string> = valid) =>
  changePassword(initialFormState, form(fields));

beforeEach(() => {
  vi.resetAllMocks();
  getUser.mockResolvedValue({ data: { user: { id: "u", email: "ana@acme.test" } } });
  for (const fn of [updateUser, resetPasswordForEmail, signOut, signInWithPassword, closeCheck])
    fn.mockResolvedValue(ok);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:54321");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon");
  vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://dashboard.example.test");
});

describe("every action", () => {
  it.each([
    ["changePassword", () => change()],
    ["sendPasswordLink", () => sendPasswordLink()],
    ["logOutOtherDevices", () => logOutOtherDevices()],
  ])("%s does nothing for a visitor who is not logged in", async (_name, run) => {
    getUser.mockResolvedValue({ data: { user: null } });
    await expect(run()).rejects.toThrow("NEXT_REDIRECT:/login");
    for (const fn of [signInWithPassword, updateUser, resetPasswordForEmail, signOut])
      expect(fn).not.toHaveBeenCalled();
  });
});

describe("changePassword", () => {
  it("checks the current password of the person logged in, then sets the new one", async () => {
    expect(await change({ ...valid, email: "someone@else.test" })).toEqual({
      status: "success",
      message: messages.passwordChanged,
    });
    expect(signInWithPassword).toHaveBeenCalledWith({
      email: "ana@acme.test",
      password: "the old one",
    });
    expect(updateUser).toHaveBeenCalledWith({
      password: "a brand new one",
      current_password: "the old one",
    });
  });

  it("leaves no trace of the check: nothing stored, and its session closed", async () => {
    await change();
    expect(createClient.mock.calls[0][2]).toEqual({
      auth: { persistSession: false, autoRefreshToken: false },
    });
    expect(closeCheck).toHaveBeenCalledWith({ scope: "local" });
    expect(signOut).not.toHaveBeenCalled();
  });

  it("changes nothing when the current password is wrong", async () => {
    signInWithPassword.mockResolvedValue(authError("invalid_credentials"));
    expect((await change()).fieldErrors).toEqual({
      currentPassword: [messages.wrongCurrentPassword],
    });
    expect(updateUser).not.toHaveBeenCalled();
  });

  it.each([
    ["rate limited", authError("over_request_rate_limit", 429), messages.rateLimited],
    ["down", authError("unexpected_failure", 500), messages.unavailable],
  ])("does not blame the password when the check is %s", async (_why, answer, message) => {
    signInWithPassword.mockResolvedValue(answer);
    expect(await change()).toEqual({ status: "error", message });
    expect(updateUser).not.toHaveBeenCalled();
  });

  it("shows field errors without calling Supabase when the input is invalid", async () => {
    const state = await change({
      currentPassword: "",
      password: "short",
      confirmPassword: "short",
    });
    expect(state.fieldErrors).toEqual({
      currentPassword: ["Enter your current password."],
      password: ["Use at least 8 characters."],
    });
    expect(signInWithPassword).not.toHaveBeenCalled();
  });

  it.each([
    ["weak_password", messages.weakPassword],
    ["same_password", messages.samePassword],
  ])("explains %s under the new password", async (code, message) => {
    updateUser.mockResolvedValue(authError(code, 422));
    expect((await change()).fieldErrors).toEqual({ password: [message] });
  });

  it("asks to log in again when Supabase wants a recent login", async () => {
    updateUser.mockResolvedValue(authError("reauthentication_needed"));
    expect((await change()).message).toBe(messages.loginTooOld);
  });

  it("never sends a password or an internal error back to the page", async () => {
    updateUser.mockRejectedValue(new Error("connect ECONNREFUSED 10.0.0.5"));
    const state = await change();
    expect(state).toEqual({ status: "error", message: messages.unavailable });
  });
});

describe("sendPasswordLink", () => {
  it("emails the person logged in a link to the page where they choose a password", async () => {
    expect(await sendPasswordLink()).toEqual({
      status: "success",
      message: messages.passwordLinkSent,
    });
    expect(resetPasswordForEmail).toHaveBeenCalledWith("ana@acme.test", {
      redirectTo: "https://dashboard.example.test/auth/callback?next=/reset-password",
    });
  });

  it("says when too many were sent: it is their own account, so nothing is revealed", async () => {
    resetPasswordForEmail.mockResolvedValue(authError("over_email_send_rate_limit", 429));
    expect((await sendPasswordLink()).message).toBe(messages.rateLimited);
  });
});

describe("logOutOtherDevices", () => {
  it("ends the other sessions and keeps this one", async () => {
    expect((await logOutOtherDevices()).status).toBe("success");
    expect(signOut).toHaveBeenCalledExactlyOnceWith({ scope: "others" });
  });

  it("does not claim success when Supabase fails", async () => {
    signOut.mockResolvedValue(authError("unexpected_failure", 500));
    expect(await logOutOtherDevices()).toEqual({ status: "error", message: messages.unavailable });
    signOut.mockRejectedValue(new Error("fetch failed"));
    expect((await logOutOtherDevices()).status).toBe("error");
  });
});
