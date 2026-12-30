import { isAuthRetryableFetchError, type AuthError } from "@supabase/supabase-js";

import { messages, type FormState } from "./form-state";

const RATE_LIMIT_CODES = new Set(["over_request_rate_limit", "over_email_send_rate_limit"]);

type Problem = "rate_limited" | "unavailable" | "other";

export function classify(error: AuthError): Problem {
  if (RATE_LIMIT_CODES.has(error.code ?? "") || error.status === 429) return "rate_limited";
  if (isAuthRetryableFetchError(error) || (error.status ?? 0) >= 500) return "unavailable";
  return "other";
}

export const problemMessage = {
  rate_limited: messages.rateLimited,
  unavailable: messages.unavailable,
} as const;

/**
 * What to say when Supabase refuses a new password, for the reasons that are the same wherever one
 * is chosen. Null for any other reason: what that means depends on the form.
 */
export function newPasswordProblem(error: AuthError): FormState | null {
  const problem = classify(error);
  if (problem !== "other") return { status: "error", message: problemMessage[problem] };
  if (error.code === "weak_password") {
    return { status: "error", fieldErrors: { password: [messages.weakPassword] } };
  }
  if (error.code === "same_password") {
    return { status: "error", fieldErrors: { password: [messages.samePassword] } };
  }
  return null;
}
