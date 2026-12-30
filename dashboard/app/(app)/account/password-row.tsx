"use client";

import Link from "next/link";
import { useActionState, useEffect, useRef, useState } from "react";

import { FormMessage } from "@/app/(auth)/_components/form-message";
import { TextField } from "@/app/(auth)/_components/text-field";
import { initialFormState, type FormState } from "@/app/(auth)/form-state";
import { Button } from "@/components/ui/button";

import { changePassword, sendPasswordLink } from "./actions";
import { Row } from "./row";

/** The password of someone who signs in with one: changed in place, by typing the current one. */
export function ChangePasswordRow() {
  const [open, setOpen] = useState(false);
  const [done, setDone] = useState<FormState>(initialFormState);
  const trigger = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);

  // The button that opened the form is gone while it is open, so focus is handed back once it closes.
  useEffect(() => {
    if (!open && wasOpen.current) trigger.current?.focus();
    wasOpen.current = open;
  }, [open]);

  return (
    <div>
      <Row
        label="Password"
        action={
          open ? null : (
            <Button
              ref={trigger}
              variant="outline"
              onClick={() => {
                setDone(initialFormState);
                setOpen(true);
              }}
            >
              Change password
            </Button>
          )
        }
      >
        Set
      </Row>
      {open ? (
        <ChangePasswordForm
          onCancel={() => setOpen(false)}
          onDone={(state) => {
            setDone(state);
            setOpen(false);
          }}
        />
      ) : null}
      {done.message ? (
        <div className="pb-3">
          <FormMessage state={done} />
        </div>
      ) : null}
    </div>
  );
}

function ChangePasswordForm({
  onCancel,
  onDone,
}: {
  onCancel: () => void;
  onDone: (state: FormState) => void;
}) {
  const form = useRef<HTMLFormElement>(null);
  const [state, formAction, pending] = useActionState(
    async (previous: FormState, formData: FormData) => {
      const next = await changePassword(previous, formData);
      if (next.status === "success") onDone(next);
      return next;
    },
    initialFormState,
  );

  useEffect(() => {
    form.current?.querySelector("input")?.focus();
  }, []);

  return (
    <form
      ref={form}
      action={formAction}
      noValidate
      aria-label="Change password"
      className="max-w-sm space-y-4 pt-1 pb-6"
    >
      <TextField
        name="currentPassword"
        label="Current password"
        type="password"
        autoComplete="current-password"
        errors={state.fieldErrors?.currentPassword}
      />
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
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" disabled={pending}>
          {pending ? "Changing…" : "Change password"}
        </Button>
        <Button variant="outline" onClick={onCancel} disabled={pending}>
          Cancel
        </Button>
        <Link href="/forgot-password" className="ml-auto text-sm underline underline-offset-4">
          Forgot it?
        </Link>
      </div>
    </form>
  );
}

/**
 * For someone who signs in with Google. It does not claim they have no password: Supabase does not
 * tell us once they have chosen one through this link, which works to change it too.
 */
export function PasswordLinkRow() {
  const [state, formAction, pending] = useActionState(sendPasswordLink, initialFormState);

  return (
    <div>
      <Row
        label="Password"
        action={
          <form action={formAction}>
            <Button type="submit" variant="outline" disabled={pending}>
              {pending ? "Sending…" : "Email me a link"}
            </Button>
          </form>
        }
      >
        Choose one through a link we email you
      </Row>
      {state.message ? (
        <div className="pb-3">
          <FormMessage state={state} />
        </div>
      ) : null}
    </div>
  );
}
