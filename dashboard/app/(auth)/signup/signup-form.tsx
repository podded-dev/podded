"use client";

import { useActionState } from "react";

import { signup } from "../actions";
import { GoogleButton, OrDivider } from "../_components/google-button";
import { FormMessage } from "../_components/form-message";
import { SubmitButton } from "../_components/submit-button";
import { TextField } from "../_components/text-field";
import { initialFormState } from "../form-state";

export function SignupForm() {
  const [state, formAction, pending] = useActionState(signup, initialFormState);

  // The live region wraps the message and is always there, so screen readers announce the
  // confirmation when it appears. (A role="status" node inserted on its own is often missed.)
  if (state.status === "success") {
    return (
      <div aria-live="polite">
        <FormMessage state={state} />
      </div>
    );
  }

  return (
    <>
      <GoogleButton />
      <OrDivider />
      <form action={formAction} noValidate className="space-y-4">
        <TextField
          name="email"
          label="Email"
          type="email"
          autoComplete="email"
          defaultValue={state.values?.email}
          errors={state.fieldErrors?.email}
        />
        <TextField
          name="password"
          label="Password"
          type="password"
          autoComplete="new-password"
          hint="At least 8 characters."
          errors={state.fieldErrors?.password}
        />
        <TextField
          name="confirmPassword"
          label="Confirm password"
          type="password"
          autoComplete="new-password"
          errors={state.fieldErrors?.confirmPassword}
        />
        <FormMessage state={state} />
        <SubmitButton pending={pending} pendingLabel="Creating account…">
          Create account
        </SubmitButton>
      </form>
    </>
  );
}
