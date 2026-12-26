import Link from "next/link";

import { InstallCommandBox } from "@/app/(app)/installations/new/install-command-box";
import { formatDateTime } from "@/lib/installations/format";
import type {
  ConfirmedMachineKey,
  MachineKeyState,
  PendingMachineKey,
} from "@/lib/installations/machine-key";

import { Fingerprint } from "./fingerprint";
import { KeyStatusBadge } from "./key-status-badge";
import { ConfirmMachineKeyButton, DismissMachineKeyButton } from "./machine-key-buttons";
import { MACHINE_KEY_COMMAND } from "./agent-commands";
import { Procedure } from "./procedure";
import type { ChainState } from "./trust-chain";

/** One key: what it is, its fingerprint to compare, when it was reported or confirmed, and actions. */
function KeyCard({
  name,
  status,
  state,
  fingerprint,
  children,
  actions,
}: {
  name: string;
  status: string;
  state: ChainState;
  fingerprint: string;
  children: React.ReactNode;
  actions?: React.ReactNode;
}) {
  return (
    <div
      role="group"
      aria-label={`${name} ${fingerprint}`}
      className="bg-card space-y-2.5 rounded-xl border p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm font-medium">{name}</span>
        <KeyStatusBadge state={state}>{status}</KeyStatusBadge>
      </div>
      <Fingerprint value={fingerprint} />
      <p className="text-muted-foreground text-sm">{children}</p>
      {actions}
    </div>
  );
}

function Confirmed({ confirmed }: { confirmed: ConfirmedMachineKey }) {
  const when = formatDateTime(confirmed.at);
  return <>{confirmed.by ? `Confirmed by ${confirmed.by} on ${when}.` : `Confirmed on ${when}.`}</>;
}

/** How to read the key on the machine, to compare it with the one shown. */
function CompareSteps() {
  return (
    <Procedure kicker="On the machine">
      <ol className="list-decimal space-y-2 pl-5 text-sm">
        <li>
          Run:
          <InstallCommandBox
            command={MACHINE_KEY_COMMAND}
            label="Copy the command that shows the machine key"
          />
          It prints the fingerprint, and the full public key. The end of the install output shows
          the fingerprint too.
        </li>
        <li>Check that every group of the fingerprint matches the one here.</li>
      </ol>
    </Procedure>
  );
}

/** Revoke access, then a new installation: what to do when someone else holds the agent key. */
function RevokeSteps({ installationId }: { installationId: string }) {
  return (
    <>
      use <strong>Revoke access</strong> on the installation&apos;s{" "}
      <Link href={`/installations/${installationId}`} className="underline">
        overview
      </Link>
      , then add the machine again as a new installation.
    </>
  );
}

/**
 * The machine key (ADR 16): the key the machine made for itself, which secrets are sealed to once an
 * owner or admin has confirmed it. Shows the confirmed key and every key waiting for a decision with,
 * for someone who may (`canManage`), Confirm and "Not this machine's key". Two keys reported one after
 * the other come first, as a warning: that is how a stolen agent key shows.
 */
export function MachineKeySection({
  installationId,
  state,
  canManage,
}: {
  installationId: string;
  state: MachineKeyState;
  canManage: boolean;
}) {
  const note = (text: React.ReactNode) => <p className="text-muted-foreground text-sm">{text}</p>;
  return (
    <section aria-labelledby="keys-machine-key" className="space-y-4">
      <h2 id="keys-machine-key" className="text-lg font-semibold">
        Machine key
      </h2>
      {note(
        "The machine makes its own key and keeps its private half. Only a confirmed key is ever used to seal secrets for this machine.",
      )}
      {state.status === "waiting"
        ? note("The machine has not reported yet: its key shows here once it does.")
        : null}
      {state.status === "not-reported" ? (
        <>
          {note(
            <>
              <Link href={`/installations/${installationId}`} className="underline">
                Update the machine
              </Link>{" "}
              to store keys safely: its agent makes the key when it starts, and its fingerprint
              shows here.
            </>,
          )}
          {note(
            <>
              If the machine is up to date, its agent could not make the key: see{" "}
              <code>journalctl -u private-ai-agent</code> on the machine.
            </>,
          )}
        </>
      ) : null}
      {state.status === "reported" ? (
        <Reported installationId={installationId} state={state} canManage={canManage} note={note} />
      ) : null}
    </section>
  );
}

function Reported({
  installationId,
  state,
  canManage,
  note,
}: {
  installationId: string;
  state: Extract<MachineKeyState, { status: "reported" }>;
  canManage: boolean;
  note: (text: React.ReactNode) => React.ReactNode;
}) {
  const { confirmed, pending, alternating, lastReportHadNoKey } = state;
  const decisions = (key: PendingMachineKey) =>
    canManage ? (
      <div className="flex flex-wrap gap-2">
        <ConfirmMachineKeyButton
          installationId={installationId}
          machineKey={key}
          label={confirmed ? "Confirm the new key" : "Confirm this key"}
        />
        <DismissMachineKeyButton installationId={installationId} machineKey={key} />
      </div>
    ) : (
      note("An owner or admin decides about it.")
    );

  return (
    <>
      {alternating ? (
        <div role="alert" className="border-destructive space-y-2 rounded-xl border-2 p-4 text-sm">
          <p className="font-semibold">Two machine keys are being reported one after the other.</p>
          <p>
            That almost certainly means someone else holds this machine&apos;s agent key and reports
            from another machine. Compare each key with what{" "}
            <code className="break-all">{MACHINE_KEY_COMMAND}</code> prints on the machine, dismiss
            the one that is not your machine&apos;s, then{" "}
            <RevokeSteps installationId={installationId} />
          </p>
        </div>
      ) : null}
      {confirmed ? (
        <KeyCard
          name={pending.length > 0 ? "Confirmed key" : "Machine key"}
          status="Confirmed"
          state="ok"
          fingerprint={confirmed.fingerprint}
        >
          <Confirmed confirmed={confirmed} />
        </KeyCard>
      ) : null}
      {confirmed && pending.length > 0 ? (
        <>
          <p role="note" className="text-sm font-medium">
            {pending.length === 1
              ? "The machine reported a different key. It is not used until you confirm it."
              : "The machine reported different keys. None is used until you confirm it."}
          </p>
          {note(
            "A machine's key changes when the machine was reinstalled, when its key file in /etc/private-ai was lost, or when someone who stole the machine's agent key reports a key of their own.",
          )}
          <p className="text-sm font-medium">Before you confirm a new key:</p>
          <CompareSteps />
          <ul className="list-disc space-y-2 pl-5 text-sm">
            <li>Confirm only if it prints the new fingerprint and you know why the key changed.</li>
            <li>
              If it prints the confirmed fingerprint, or nobody reinstalled the machine or touched
              its files, do not confirm: someone else may hold its agent key. Dismiss the key, then{" "}
              <RevokeSteps installationId={installationId} />
            </li>
          </ul>
        </>
      ) : null}
      {!confirmed && pending.length > 0 ? <CompareSteps /> : null}
      {pending.map((key) => (
        <KeyCard
          key={key.recipient}
          name={confirmed ? "New key" : "Machine key"}
          status={confirmed ? "New key, not confirmed" : "Not confirmed"}
          state="action"
          fingerprint={key.fingerprint}
          actions={decisions(key)}
        >
          Reported by the machine on {formatDateTime(key.reportedAt)}.
        </KeyCard>
      ))}
      {!confirmed && pending.length === 0
        ? note(
            "No key of this machine is confirmed or waiting: every key it reported was dismissed. If one was dismissed by mistake, add the machine again as a new installation.",
          )
        : null}
      {lastReportHadNoKey
        ? note(
            <>
              The machine&apos;s last report carried no machine key. On the machine, check{" "}
              <code>age --version</code> and <code>journalctl -u private-ai-agent</code>.
            </>,
          )
        : null}
    </>
  );
}
