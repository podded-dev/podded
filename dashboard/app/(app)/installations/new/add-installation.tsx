"use client";

import { CircleCheck, LoaderCircle, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { useActionState, useEffect, useRef, useState } from "react";

import { FormMessage } from "@/app/(auth)/_components/form-message";
import { SubmitButton } from "@/app/(auth)/_components/submit-button";
import { TextField } from "@/app/(auth)/_components/text-field";
import { Button, buttonVariants } from "@/components/ui/button";
import { formatExpiry } from "@/lib/installations/format";
import { INSTALLATION_NAME_MAX_LENGTH, installationNameSchema } from "@/lib/installations/name";

import { createInstallation } from "../actions";
import { buildInstallCommand, buildReadFirstCommands } from "./install-command";
import { InstallCommandBox } from "./install-command-box";
import { useInstallationStatus } from "./use-installation-status";

/**
 * A heading that takes focus when it appears. The form is replaced by the command, and the command
 * by "Connected": without this a screen reader user would not be told the view changed.
 */
function FocusedHeading({ children }: { children: React.ReactNode }) {
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => ref.current?.focus(), []);
  return (
    <h2 ref={ref} tabIndex={-1} className="text-lg font-semibold outline-none">
      {children}
    </h2>
  );
}

type State =
  | { status: "idle" }
  | { status: "error"; message?: string; nameErrors?: string[]; name: string }
  | { status: "created"; installationId: string; name: string; token: string; expiresAt: string };

const initialState: State = { status: "idle" };

/**
 * Add an installation: ask for a name, then show the one-time install command and wait for the
 * agent on the machine to connect. The token lives only in this component's state: not in the
 * address, not in storage, and it leaves the page as soon as the agent has used it.
 */
export function AddInstallation({
  organizationId,
  dashboardUrl,
}: {
  organizationId: string;
  dashboardUrl: string;
}) {
  // Changing the key throws the old flow away, token included: "add another" starts clean.
  const [attempt, setAttempt] = useState(0);
  return (
    <AddInstallationFlow
      key={attempt}
      organizationId={organizationId}
      dashboardUrl={dashboardUrl}
      onAddAnother={() => setAttempt((n) => n + 1)}
    />
  );
}

function AddInstallationFlow({
  organizationId,
  dashboardUrl,
  onAddAnother,
}: {
  organizationId: string;
  dashboardUrl: string;
  onAddAnother: () => void;
}) {
  const [state, formAction, pending] = useActionState(
    async (_previous: State, formData: FormData): Promise<State> => {
      const typed = formData.get("name");
      const name = typeof typed === "string" ? typed : "";

      const parsed = installationNameSchema.safeParse(name);
      if (!parsed.success) {
        return { status: "error", nameErrors: parsed.error.issues.map((i) => i.message), name };
      }

      try {
        const result = await createInstallation(organizationId, parsed.data);
        if (result.status === "error") return { status: "error", message: result.message, name };
        return {
          status: "created",
          installationId: result.installationId,
          name: parsed.data,
          token: result.token,
          expiresAt: result.expiresAt,
        };
      } catch {
        return { status: "error", message: "Something went wrong. Try again.", name };
      }
    },
    initialState,
  );

  if (state.status === "created") {
    return (
      <EnrollmentPanel
        installation={state}
        dashboardUrl={dashboardUrl}
        onAddAnother={onAddAnother}
      />
    );
  }

  return (
    <form action={formAction} noValidate className="max-w-md space-y-4">
      <TextField
        name="name"
        label="Installation name"
        hint={`Something that tells you which machine this is, up to ${INSTALLATION_NAME_MAX_LENGTH} characters.`}
        defaultValue={state.status === "error" ? state.name : undefined}
        errors={state.status === "error" ? state.nameErrors : undefined}
      />
      <FormMessage state={state.status === "error" ? state : { status: "idle" }} />
      <SubmitButton pending={pending} pendingLabel="Adding…">
        Add installation
      </SubmitButton>
    </form>
  );
}

function EnrollmentPanel({
  installation,
  dashboardUrl,
  onAddAnother,
}: {
  installation: Extract<State, { status: "created" }>;
  dashboardUrl: string;
  onAddAnother: () => void;
}) {
  const readFirst = buildReadFirstCommands(installation.token, dashboardUrl);
  const { status, checkFailed } = useInstallationStatus({
    installationId: installation.installationId,
    expiresAt: installation.expiresAt,
  });

  // The token is spent: nothing left to copy, and nothing secret left on the page.
  if (status === "connected") {
    return (
      <section className="max-w-xl space-y-4">
        <div className="flex items-center gap-2">
          <CircleCheck aria-hidden="true" className="size-6" />
          <FocusedHeading>Connected</FocusedHeading>
        </div>
        <p className="text-muted-foreground text-sm">
          {installation.name} has enrolled and is now reporting to your dashboard.
        </p>
        <div className="flex flex-wrap gap-2">
          <Link href="/installations" className={buttonVariants()}>
            View installations
          </Link>
          <Button type="button" variant="outline" onClick={onAddAnother}>
            Add another installation
          </Button>
        </div>
      </section>
    );
  }

  if (status === "expired") {
    return (
      <section className="max-w-xl space-y-4">
        <FocusedHeading>Token expired</FocusedHeading>
        <p role="status" className="text-sm">
          The token for {installation.name} has expired before the agent used it. Add the
          installation again to get a new one.
        </p>
        <Button type="button" onClick={onAddAnother}>
          Add another installation
        </Button>
      </section>
    );
  }

  return (
    <section className="max-w-xl space-y-4">
      <div>
        <FocusedHeading>Run this command on the machine</FocusedHeading>
        <p className="text-muted-foreground mt-1 text-sm">
          Run it with administrator rights on the machine that will host {installation.name}.
        </p>
      </div>

      <InstallCommandBox command={buildInstallCommand(installation.token, dashboardUrl)} />

      <div className="space-y-2">
        <h3 className="text-sm font-medium">Prefer to read the script first?</h3>
        <p className="text-muted-foreground text-sm">Download it, read it, then run it:</p>
        <InstallCommandBox command={readFirst.download} label="Copy download command" />
        <InstallCommandBox command={readFirst.run} label="Copy run command" />
      </div>

      <div role="note" className="flex gap-2 rounded-lg border border-dashed p-3 text-sm">
        <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
        <p>
          This token is shown only once: copy the command now, because it cannot be shown again
          after you leave this page. It works one time and expires on{" "}
          <time dateTime={installation.expiresAt} className="font-medium">
            {formatExpiry(installation.expiresAt)}
          </time>
          . If you leave without running it, add the installation again to get a new token: this one
          stays listed as Pending.
        </p>
      </div>

      <p role="status" className="text-muted-foreground flex items-center gap-2 text-sm">
        <LoaderCircle aria-hidden="true" className="size-4 shrink-0 motion-safe:animate-spin" />
        <span>
          Waiting for the agent to connect…
          {checkFailed ? " We cannot check right now, and will keep trying." : null}
        </span>
      </p>
    </section>
  );
}
