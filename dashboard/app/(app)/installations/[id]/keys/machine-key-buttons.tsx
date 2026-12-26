"use client";

import { AlertDialog } from "@base-ui/react/alert-dialog";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import type { MachineKey } from "@/lib/contracts";

import type { MachineKeyActionResult } from "./action-results";
import { confirmKey, dismissKey } from "./actions";
import { MACHINE_KEY_COMMAND } from "./agent-commands";

/** The fingerprint to compare, as the dialogs show it. */
function Fingerprint({ machineKey }: { machineKey: MachineKey }) {
  return (
    <code className="bg-muted text-foreground block rounded px-2 py-1 font-mono">
      {machineKey.fingerprint}
    </code>
  );
}

/**
 * A decision about a key waiting for one, behind a dialog that says what it means first. The key
 * decided about is the one shown: if someone decided about it meanwhile, the server refuses.
 */
function DecisionButton({
  label,
  variant,
  title,
  children,
  confirmLabel,
  busyLabel,
  done,
  decide,
}: {
  label: string;
  variant?: "outline";
  title: string;
  children: React.ReactNode;
  confirmLabel: string;
  busyLabel: string;
  done: string;
  decide: () => Promise<MachineKeyActionResult>;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [decided, setDecided] = useState(false);

  async function confirm() {
    setBusy(true);
    setError(null);
    const result = await decide();
    setBusy(false);
    if (result.status === "ok") {
      setDecided(true);
      setOpen(false);
    } else {
      setError(result.message);
    }
  }

  if (decided) {
    return (
      <p role="status" className="text-sm">
        {done}
      </p>
    );
  }

  return (
    <AlertDialog.Root
      open={open}
      onOpenChange={(next) => {
        if (busy) return;
        setOpen(next);
        if (!next) setError(null);
      }}
    >
      <AlertDialog.Trigger render={<Button variant={variant} />}>{label}</AlertDialog.Trigger>
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className="fixed inset-0 bg-black/40" />
        <AlertDialog.Popup className="bg-background fixed top-1/2 left-1/2 w-[min(32rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 space-y-4 rounded-xl border p-6 shadow-lg">
          <AlertDialog.Title className="text-lg font-semibold">{title}</AlertDialog.Title>
          <AlertDialog.Description className="text-muted-foreground space-y-3 text-sm">
            {children}
          </AlertDialog.Description>
          {error ? (
            <p role="alert" className="text-destructive text-sm">
              {error}
            </p>
          ) : null}
          <div className="flex justify-end gap-2">
            <AlertDialog.Close render={<Button variant="outline" disabled={busy} />}>
              Cancel
            </AlertDialog.Close>
            <Button onClick={confirm} disabled={busy}>
              {busy ? busyLabel : confirmLabel}
            </Button>
          </div>
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}

/**
 * Confirm (ADR 16): only a confirmed key is ever used to seal secrets for the machine, so the dialog
 * repeats the fingerprint and asks the person to check it against what the machine prints first.
 */
export function ConfirmMachineKeyButton({
  installationId,
  machineKey,
  label,
}: {
  installationId: string;
  machineKey: MachineKey;
  label: string;
}) {
  return (
    <DecisionButton
      label={label}
      title="Confirm this machine key?"
      confirmLabel="Confirm"
      busyLabel="Confirming…"
      done="Machine key confirmed."
      decide={() => confirmKey(installationId, machineKey.recipient)}
    >
      <span className="block">Confirm only if the machine prints exactly this fingerprint:</span>
      <Fingerprint machineKey={machineKey} />
      <span className="block">
        To see it, run{" "}
        <code className="bg-muted rounded px-1 py-0.5 break-all">{MACHINE_KEY_COMMAND}</code> on the
        machine.
      </span>
    </DecisionButton>
  );
}

/**
 * "Not this machine's key": dismissed for good. A key the machine does not have was reported with its
 * agent key, so the dialog says what that means and what to do next.
 */
export function DismissMachineKeyButton({
  installationId,
  machineKey,
}: {
  installationId: string;
  machineKey: MachineKey;
}) {
  return (
    <DecisionButton
      label="Not this machine's key"
      variant="outline"
      title="Not this machine's key?"
      confirmLabel="Dismiss the key"
      busyLabel="Dismissing…"
      done="Key dismissed."
      decide={() => dismissKey(installationId, machineKey.recipient)}
    >
      <span className="block">
        Dismiss this key only if the machine does not print this fingerprint:
      </span>
      <Fingerprint machineKey={machineKey} />
      <span className="block">
        A dismissed key is never used, and cannot be confirmed later. It was reported with this
        installation&apos;s agent key, so someone else may hold this machine&apos;s agent key: then
        use <strong>Revoke access</strong> on the installation&apos;s overview, and add the machine
        again as a new installation.
      </span>
    </DecisionButton>
  );
}
