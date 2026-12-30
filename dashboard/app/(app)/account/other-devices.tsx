"use client";

import { useActionState } from "react";

import { FormMessage } from "@/app/(auth)/_components/form-message";
import { initialFormState } from "@/app/(auth)/form-state";
import { Button } from "@/components/ui/button";

import { logOutOtherDevices } from "./actions";

export function OtherDevices() {
  const [state, formAction, pending] = useActionState(logOutOtherDevices, initialFormState);

  return (
    <section className="space-y-3 rounded-xl border p-6">
      <h2 className="text-base font-medium">Other devices</h2>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
        <p className="text-muted-foreground text-sm">
          Logs you out of every other browser. You stay logged in here.
        </p>
        <form action={formAction}>
          <Button type="submit" variant="outline" disabled={pending}>
            {pending ? "Logging out…" : "Log out other devices"}
          </Button>
        </form>
      </div>
      <FormMessage state={state} />
    </section>
  );
}
