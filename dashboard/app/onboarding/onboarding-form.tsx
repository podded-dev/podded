"use client";

import { useActionState } from "react";

import { FormMessage } from "../(auth)/_components/form-message";
import { SubmitButton } from "../(auth)/_components/submit-button";
import { TextField } from "../(auth)/_components/text-field";
import { createOrganization } from "./actions";
import { initialOnboardingState } from "./state";

export function OnboardingForm() {
  const [state, formAction, pending] = useActionState(createOrganization, initialOnboardingState);

  return (
    <form action={formAction} noValidate className="space-y-4">
      <TextField
        name="name"
        label="Organization name"
        autoComplete="organization"
        hint="Between 2 and 60 characters."
        defaultValue={state.values?.name}
        errors={state.fieldErrors?.name}
      />
      <FormMessage state={state} />
      <SubmitButton pending={pending} pendingLabel="Creating…">
        Create organization
      </SubmitButton>
    </form>
  );
}
