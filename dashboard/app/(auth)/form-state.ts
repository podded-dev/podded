import type { FieldErrors } from "./schemas";

export type FormState = {
  status: "idle" | "error" | "success";
  /** A message about the form as a whole (not about one field). */
  message?: string;
  fieldErrors?: FieldErrors;
  /** Values to put back in the form after an error. Never passwords. */
  values?: { email?: string };
};

export const initialFormState: FormState = { status: "idle" };

export const messages = {
  loginFailed: "Incorrect email or password.",
  emailNotConfirmed: "Confirm your email address first: open the link we sent you, then log in.",
  rateLimited: "Too many attempts. Wait a minute and try again.",
  unavailable: "Something went wrong on our side. Try again in a moment.",
  signupCheckEmail:
    "Check your inbox. If this email can be used, we sent a link to confirm your account.",
  weakPassword: "That password is too weak. Choose a longer one with a mix of characters.",
  forgotPasswordSent: "If an account exists for this email, we sent a link to reset your password.",
  resetLinkExpired: "This reset link has expired. Request a new one.",
  samePassword: "Choose a password different from your current one.",
  wrongCurrentPassword: "That is not your current password.",
  loginTooOld: "You logged in too long ago to change your password. Log out, log in and try again.",
  passwordChanged: "Password changed.",
  passwordLinkSent: "Check your inbox: we sent you a link to choose a password.",
  otherDevicesLoggedOut: "Your other devices are logged out.",
} as const;
