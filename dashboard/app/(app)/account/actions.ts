"use server";

import type { AuthError } from "@supabase/supabase-js";
import { redirect } from "next/navigation";

import { classify, newPasswordProblem, problemMessage } from "@/app/(auth)/auth-problems";
import { messages, type FormState } from "@/app/(auth)/form-state";
import { sendResetEmail } from "@/app/(auth)/reset-email";
import { changePasswordSchema, fieldErrorsFrom } from "@/app/(auth)/schemas";
import { checkPassword } from "@/lib/server/check-password";
import { LOGIN_PATH } from "@/lib/supabase/route-access";
import { createServerSupabase } from "@/lib/supabase/server";

// Each of these acts on the account of whoever is logged in, never on one named by the form.

const failure = (message: string): FormState => ({ status: "error", message });
const success = (message: string): FormState => ({ status: "success", message });

/** The message for an error that has no field of its own to go under. */
function generalFailure(error: AuthError): FormState {
  const problem = classify(error);
  return failure(problem === "other" ? messages.unavailable : problemMessage[problem]);
}

/** The email of the person logged in, or a redirect to /login. */
async function requireEmail(): Promise<string> {
  const supabase = await createServerSupabase();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user?.email) redirect(LOGIN_PATH);
  return user.email;
}

/**
 * Changes the password of someone who knows the current one: an unlocked computer is not enough to
 * take over the account.
 */
export async function changePassword(_previous: FormState, formData: FormData): Promise<FormState> {
  const email = await requireEmail();
  const parsed = changePasswordSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { status: "error", fieldErrors: fieldErrorsFrom(parsed.error) };

  const { currentPassword, password } = parsed.data;
  try {
    const refused = await checkPassword(email, currentPassword);
    if (refused?.code === "invalid_credentials") {
      return {
        status: "error",
        fieldErrors: { currentPassword: [messages.wrongCurrentPassword] },
      };
    }
    if (refused) return generalFailure(refused);

    const supabase = await createServerSupabase();
    const { error } = await supabase.auth.updateUser({
      password,
      current_password: currentPassword,
    });
    if (error?.code === "reauthentication_needed") return failure(messages.loginTooOld);
    if (error) return newPasswordProblem(error) ?? failure(messages.unavailable);
  } catch {
    return failure(messages.unavailable);
  }
  return success(messages.passwordChanged);
}

/**
 * Emails a link to choose a password, to someone who signs in with Google and so has no current
 * password to type.
 */
export async function sendPasswordLink(): Promise<FormState> {
  const email = await requireEmail();
  try {
    const error = await sendResetEmail(email);
    if (error) return generalFailure(error);
  } catch {
    return failure(messages.unavailable);
  }
  return success(messages.passwordLinkSent);
}

/** Ends every session of this person but the one asking. */
export async function logOutOtherDevices(): Promise<FormState> {
  // Checked first: Supabase's client reports success when the session asking is itself no longer valid.
  await requireEmail();
  try {
    const supabase = await createServerSupabase();
    const { error } = await supabase.auth.signOut({ scope: "others" });
    if (error) return generalFailure(error);
  } catch {
    return failure(messages.unavailable);
  }
  return success(messages.otherDevicesLoggedOut);
}
