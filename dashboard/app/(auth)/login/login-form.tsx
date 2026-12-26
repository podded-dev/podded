"use client";

import Link from "next/link";
import { useActionState } from "react";

import { login } from "../actions";
import { authLinkClass } from "../_components/auth-card";
import { GoogleButton, OrDivider } from "../_components/google-button";
import { FormMessage } from "../_components/form-message";
import { SubmitButton } from "../_components/submit-button";
import { TextField } from "../_components/text-field";
import { initialFormState } from "../form-state";

export function LoginForm({ notice }: { notice?: string }) {
  const [state, formAction, pending] = useActionState(login, initialFormState);

  return (
    <>
      <GoogleButton />
      <OrDivider />
      <form action={formAction} noValidate className="space-y-4">
        {notice && state.status === "idle" ? (
          <FormMessage state={{ status: "error", message: notice }} />
        ) : null}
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
          autoComplete="current-password"
          errors={state.fieldErrors?.password}
        />
        <div className="text-right text-sm">
          <Link href="/forgot-password" className={authLinkClass}>
            Forgot your password?
          </Link>
        </div>
        <FormMessage state={state} />
        <SubmitButton pending={pending} pendingLabel="Logging in…">
          Log in
        </SubmitButton>
      </form>
    </>
  );
}
