/** Value of `?error=` that /auth/callback sends when an emailed link cannot be used. */
export const INVALID_LINK_ERROR = "invalid_link";

/** Values of `?error=` after a Google sign-in that did not finish. */
export const GOOGLE_CANCELLED_ERROR = "google_cancelled";
export const GOOGLE_FAILED_ERROR = "google_failed";

const NOTICES = new Map<string, string>([
  [
    INVALID_LINK_ERROR,
    "That link did not work. It may have expired, or been opened in a different browser than the one you asked from. Request a new one.",
  ],
  [GOOGLE_CANCELLED_ERROR, "Google sign-in was cancelled. You are not logged in."],
  [
    GOOGLE_FAILED_ERROR,
    "Google sign-in did not work. You are not logged in. Try again, or use your email and password.",
  ],
]);

/** The message for a `?error=` value, or nothing. The value comes from the URL, so it is untrusted. */
export function noticeFor(error: unknown): string | undefined {
  return typeof error === "string" ? NOTICES.get(error) : undefined;
}
