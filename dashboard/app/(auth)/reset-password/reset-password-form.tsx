"use client";

import Link from "next/link";
import { useActionState } from "react";

import { resetPassword } from "../actions";
import { authLinkClass } from "../_components/auth-card";
import { FormMessage } from "../_components/form-message";
import { SubmitButton } from "../_components/submit-button";
import { TextField } from "../_components/text-field";
import { initialFormState } from "../form-state";

export function ResetPasswordForm() {
  const [state, formAction, pending] = useActionState(resetPassword, initialFormState);

  return (
    <form action={formAction} noValidate className="space-y-4">
      <TextField
        name="password"
        label="New password"
        type="password"
        autoComplete="new-password"
        hint="At least 8 characters."
        errors={state.fieldErrors?.password}
      />
      <TextField
        name="confirmPassword"
        label="Confirm new password"
        type="password"
        autoComplete="new-password"
        errors={state.fieldErrors?.confirmPassword}
      />
      <FormMessage state={state} />
      {state.status === "error" && state.message ? (
        <p className="text-sm">
          <Link href="/forgot-password" className={authLinkClass}>
            Request a new link
          </Link>
        </p>
      ) : null}
      <SubmitButton pending={pending} pendingLabel="Saving…">
        Save new password
      </SubmitButton>
    </form>
  );
}
