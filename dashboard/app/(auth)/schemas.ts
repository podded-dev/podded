import { z } from "zod";

/** Field name to the messages to show under that field. */
export type FieldErrors = Record<string, string[]>;

const EMAIL_MESSAGE = "Enter a valid email address.";

const email = z.string({ error: EMAIL_MESSAGE }).trim().toLowerCase().pipe(z.email(EMAIL_MESSAGE));

// bcrypt, which Supabase uses to hash passwords, only reads the first 72 BYTES. Accents and emoji
// take more than one byte each, so count bytes, not characters.
const MAX_PASSWORD_BYTES = 72;
const utf8 = new TextEncoder();

const newPassword = z
  .string({ error: "Enter a password." })
  .min(8, "Use at least 8 characters.")
  .refine((value) => utf8.encode(value).length <= MAX_PASSWORD_BYTES, {
    error:
      "That password is too long. Use at most 72 characters (accents and emoji count as more).",
  });

const confirmPassword = z.string({ error: "Confirm your password." });

function mustMatch(value: { password: string; confirmPassword: string }, ctx: z.RefinementCtx) {
  if (value.password !== value.confirmPassword) {
    ctx.addIssue({
      code: "custom",
      path: ["confirmPassword"],
      message: "The passwords do not match.",
    });
  }
}

export const loginSchema = z.object({
  email,
  // Strength is only judged when a password is chosen, never when one is typed to log in.
  password: z.string({ error: "Enter your password." }).min(1, "Enter your password."),
});

export const signupSchema = z
  .object({ email, password: newPassword, confirmPassword })
  .superRefine(mustMatch);

export const forgotPasswordSchema = z.object({ email });

export const resetPasswordSchema = z
  .object({ password: newPassword, confirmPassword })
  .superRefine(mustMatch);

export const changePasswordSchema = z
  .object({
    currentPassword: z
      .string({ error: "Enter your current password." })
      .min(1, "Enter your current password."),
    password: newPassword,
    confirmPassword,
  })
  .superRefine(mustMatch);

export function fieldErrorsFrom(error: z.ZodError): FieldErrors {
  const errors: FieldErrors = {};
  for (const issue of error.issues) {
    (errors[String(issue.path[0])] ??= []).push(issue.message);
  }
  return errors;
}
