"use server";

import { isAuthRetryableFetchError, type AuthError } from "@supabase/supabase-js";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import type { ZodError } from "zod";

import { getPublicEnv } from "@/lib/env";
import { SIGNED_IN_HOME_PATH } from "@/lib/supabase/route-access";
import { createServerSupabase } from "@/lib/supabase/server";

import { GOOGLE_FAILED_ERROR } from "./login-notice";
import { GOOGLE_FLOW_COOKIE } from "./google-flow";
import { messages, type FormState } from "./form-state";
import {
  fieldErrorsFrom,
  forgotPasswordSchema,
  loginSchema,
  resetPasswordSchema,
  signupSchema,
} from "./schemas";

// Everything a form needs to say goes back as a FormState, and none of it echoes the password.
// Messages never reveal whether an email has an account (see forgotPassword and signup).

const RATE_LIMIT_CODES = new Set(["over_request_rate_limit", "over_email_send_rate_limit"]);

type Problem = "rate_limited" | "unavailable" | "other";

function classify(error: AuthError): Problem {
  if (RATE_LIMIT_CODES.has(error.code ?? "") || error.status === 429) return "rate_limited";
  if (isAuthRetryableFetchError(error) || (error.status ?? 0) >= 500) return "unavailable";
  return "other";
}

const problemMessage = {
  rate_limited: messages.rateLimited,
  unavailable: messages.unavailable,
} as const;

function formFields(formData: FormData) {
  return Object.fromEntries(formData);
}

/** The state for input that failed validation: field errors, and the email back (never a password). */
function invalidInput(error: ZodError, formData: FormData): FormState {
  const email = formData.get("email");
  return {
    status: "error",
    fieldErrors: fieldErrorsFrom(error),
    ...(typeof email === "string" && { values: { email } }),
  };
}

const failure = (message: string, email?: string): FormState => ({
  status: "error",
  message,
  ...(email !== undefined && { values: { email } }),
});

const unavailable = (email?: string) => failure(messages.unavailable, email);

export async function login(_previous: FormState, formData: FormData): Promise<FormState> {
  const parsed = loginSchema.safeParse(formFields(formData));
  if (!parsed.success) return invalidInput(parsed.error, formData);

  const { email, password } = parsed.data;
  try {
    const supabase = await createServerSupabase();
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) {
      const problem = classify(error);
      if (problem !== "other") return failure(problemMessage[problem], email);
      if (error.code === "email_not_confirmed") return failure(messages.emailNotConfirmed, email);
      // Same answer for a wrong password and an unknown email.
      return failure(messages.loginFailed, email);
    }
  } catch {
    return unavailable(email);
  }

  redirect(SIGNED_IN_HOME_PATH);
}

export async function signup(_previous: FormState, formData: FormData): Promise<FormState> {
  const parsed = signupSchema.safeParse(formFields(formData));
  if (!parsed.success) return invalidInput(parsed.error, formData);

  const { email, password } = parsed.data;
  let signedIn = false;
  try {
    const supabase = await createServerSupabase();
    const { data, error } = await supabase.auth.signUp({
      email,
      password,
      options: {
        emailRedirectTo: new URL("/auth/callback", getPublicEnv().NEXT_PUBLIC_SITE_URL).href,
      },
    });

    if (error) {
      const problem = classify(error);
      if (problem !== "other") return failure(problemMessage[problem], email);
      if (error.code === "weak_password") {
        return {
          status: "error",
          fieldErrors: { password: [messages.weakPassword] },
          values: { email },
        };
      }
      // An email that already has an account looks exactly like a new signup.
      if (error.code !== "user_already_exists") return unavailable(email);
    } else {
      signedIn = data.session !== null;
    }
  } catch {
    return unavailable(email);
  }

  // Only when email confirmation is switched off in Supabase (local development).
  if (signedIn) redirect(SIGNED_IN_HOME_PATH);
  return { status: "success", message: messages.signupCheckEmail };
}

export async function forgotPassword(_previous: FormState, formData: FormData): Promise<FormState> {
  const parsed = forgotPasswordSchema.safeParse(formFields(formData));
  if (!parsed.success) return invalidInput(parsed.error, formData);

  const { email } = parsed.data;
  try {
    const supabase = await createServerSupabase();
    const { error } = await supabase.auth.resetPasswordForEmail(email, {
      redirectTo: new URL(
        "/auth/callback?next=/reset-password",
        getPublicEnv().NEXT_PUBLIC_SITE_URL,
      ).href,
    });
    // Only failures that do not depend on the email may be shown. Anything else looks like success:
    // "no such user", and also the per-user email throttle, which Supabase applies only to
    // accounts that exist (showing it would reveal that the email has one).
    if (error && error.code !== "over_email_send_rate_limit") {
      const problem = classify(error);
      if (problem !== "other") return failure(problemMessage[problem], email);
    }
  } catch {
    return unavailable(email);
  }

  return { status: "success", message: messages.forgotPasswordSent };
}

export async function resetPassword(_previous: FormState, formData: FormData): Promise<FormState> {
  const parsed = resetPasswordSchema.safeParse(formFields(formData));
  if (!parsed.success) return invalidInput(parsed.error, formData);

  try {
    const supabase = await createServerSupabase();
    const { error } = await supabase.auth.updateUser({ password: parsed.data.password });
    if (error) {
      const problem = classify(error);
      if (problem !== "other") return failure(problemMessage[problem]);
      if (error.code === "weak_password") {
        return { status: "error", fieldErrors: { password: [messages.weakPassword] } };
      }
      if (error.code === "same_password") {
        return { status: "error", fieldErrors: { password: [messages.samePassword] } };
      }
      if (error.code === "session_not_found" || error.status === 401) {
        return failure(messages.resetLinkExpired);
      }
      return unavailable();
    }
  } catch {
    return unavailable();
  }

  redirect(SIGNED_IN_HOME_PATH);
}

/**
 * Starts "Continue with Google": Supabase builds the Google address, the visitor signs in there,
 * and Google sends them back through Supabase to /auth/callback. A short-lived cookie records that
 * a Google sign-in is under way so the callback can tell a cancelled Google sign-in from a bad
 * emailed link. Supabase alone holds the Google client secret.
 */
export async function signInWithGoogle(): Promise<void> {
  let url: string | undefined;
  try {
    const supabase = await createServerSupabase();
    const { data, error } = await supabase.auth.signInWithOAuth({
      provider: "google",
      options: {
        redirectTo: new URL("/auth/callback", getPublicEnv().NEXT_PUBLIC_SITE_URL).href,
        skipBrowserRedirect: true,
      },
    });
    if (!error) url = data.url;
    if (url) {
      (await cookies()).set(GOOGLE_FLOW_COOKIE, "1", {
        httpOnly: true,
        sameSite: "lax",
        secure: new URL(url).protocol === "https:" && process.env.NODE_ENV === "production",
        path: "/auth/callback",
        maxAge: 600,
      });
    }
  } catch {
    url = undefined;
  }

  redirect(url ?? `/login?error=${GOOGLE_FAILED_ERROR}`);
}
