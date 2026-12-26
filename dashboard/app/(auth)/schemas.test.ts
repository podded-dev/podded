import { describe, expect, it } from "vitest";

import {
  forgotPasswordSchema,
  loginSchema,
  resetPasswordSchema,
  signupSchema,
  type FieldErrors,
} from "./schemas";

function errorsOf(result: {
  success: boolean;
  error?: { issues: { path: PropertyKey[]; message: string }[] };
}) {
  const errors: FieldErrors = {};
  if (!result.success) {
    for (const issue of result.error!.issues) {
      const field = String(issue.path[0]);
      (errors[field] ??= []).push(issue.message);
    }
  }
  return errors;
}

describe("loginSchema", () => {
  it("accepts an email and a password, and normalises the email", () => {
    expect(loginSchema.parse({ email: "  Ana@Example.COM ", password: "x" })).toEqual({
      email: "ana@example.com",
      password: "x",
    });
  });

  it("does not judge the password's strength, only that it is there", () => {
    expect(loginSchema.safeParse({ email: "a@b.co", password: "a" }).success).toBe(true);
    expect(errorsOf(loginSchema.safeParse({ email: "a@b.co", password: "" })).password).toEqual([
      "Enter your password.",
    ]);
  });

  it.each(["", "nope", "a@", "@b.co", "a b@c.co"])("rejects the email %j", (email) => {
    expect(errorsOf(loginSchema.safeParse({ email, password: "x" })).email).toEqual([
      "Enter a valid email address.",
    ]);
  });

  it("treats a missing field like an empty one", () => {
    const errors = errorsOf(loginSchema.safeParse({}));
    expect(errors.email).toBeDefined();
    expect(errors.password).toBeDefined();
  });
});

describe("signupSchema", () => {
  const valid = { email: "a@b.co", password: "correct horse", confirmPassword: "correct horse" };

  it("accepts a valid signup", () => {
    expect(signupSchema.parse(valid)).toEqual(valid);
  });

  it("requires at least 8 characters", () => {
    const errors = errorsOf(
      signupSchema.safeParse({ ...valid, password: "short", confirmPassword: "short" }),
    );
    expect(errors.password).toEqual(["Use at least 8 characters."]);
  });

  it("allows 72 bytes and rejects 73 (the limit of the password hash)", () => {
    const tooLongMessage = [
      "That password is too long. Use at most 72 characters (accents and emoji count as more).",
    ];
    const ok = "x".repeat(72);
    expect(signupSchema.safeParse({ ...valid, password: ok, confirmPassword: ok }).success).toBe(
      true,
    );
    const tooLong = "x".repeat(73);
    expect(
      errorsOf(signupSchema.safeParse({ ...valid, password: tooLong, confirmPassword: tooLong }))
        .password,
    ).toEqual(tooLongMessage);
  });

  it("counts bytes, not characters: 36 accented letters fit, 37 do not", () => {
    const fits = "é".repeat(36); // 72 bytes
    const tooBig = "é".repeat(37); // 74 bytes, only 37 characters
    expect(
      signupSchema.safeParse({ ...valid, password: fits, confirmPassword: fits }).success,
    ).toBe(true);
    expect(
      signupSchema.safeParse({ ...valid, password: tooBig, confirmPassword: tooBig }).success,
    ).toBe(false);
  });

  it("says when the two passwords differ, on the confirmation field", () => {
    const errors = errorsOf(signupSchema.safeParse({ ...valid, confirmPassword: "different one" }));
    expect(errors.confirmPassword).toEqual(["The passwords do not match."]);
    expect(errors.password).toBeUndefined();
  });

  it("reports every problem at once", () => {
    const errors = errorsOf(
      signupSchema.safeParse({ email: "x", password: "a", confirmPassword: "b" }),
    );
    expect(Object.keys(errors).sort()).toEqual(["confirmPassword", "email", "password"]);
  });
});

describe("forgotPasswordSchema", () => {
  it("accepts an email", () => {
    expect(forgotPasswordSchema.parse({ email: "A@b.co" })).toEqual({ email: "a@b.co" });
  });

  it("rejects an invalid email", () => {
    expect(errorsOf(forgotPasswordSchema.safeParse({ email: "x" })).email).toEqual([
      "Enter a valid email address.",
    ]);
  });
});

describe("resetPasswordSchema", () => {
  it("has the same password rules as signup", () => {
    expect(
      resetPasswordSchema.safeParse({ password: "long enough", confirmPassword: "long enough" })
        .success,
    ).toBe(true);
    expect(
      errorsOf(resetPasswordSchema.safeParse({ password: "short", confirmPassword: "short" }))
        .password,
    ).toEqual(["Use at least 8 characters."]);
    expect(
      errorsOf(resetPasswordSchema.safeParse({ password: "long enough", confirmPassword: "other" }))
        .confirmPassword,
    ).toEqual(["The passwords do not match."]);
  });
});
