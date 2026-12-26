"use client";

import { useActionState } from "react";

import { forgotPassword } from "../actions";
import { FormMessage } from "../_components/form-message";
import { SubmitButton } from "../_components/submit-button";
import { TextField } from "../_components/text-field";
import { initialFormState } from "../form-state";

export function ForgotPasswordForm() {
  const [state, formAction, pending] = useActionState(forgotPassword, initialFormState);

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
    <form action={formAction} noValidate className="space-y-4">
      <TextField
        name="email"
        label="Email"
        type="email"
        autoComplete="email"
        defaultValue={state.values?.email}
        errors={state.fieldErrors?.email}
      />
      <FormMessage state={state} />
      <SubmitButton pending={pending} pendingLabel="Sending…">
        Send reset link
      </SubmitButton>
    </form>
  );
}
