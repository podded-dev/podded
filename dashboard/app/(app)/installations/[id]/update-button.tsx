"use client";

import { AlertDialog } from "@base-ui/react/alert-dialog";
import { useState } from "react";

import { Button } from "@/components/ui/button";

import { requestUpdate } from "../actions";

/**
 * "Update" with a confirmation dialog, on one installation at a time (ADR 9). Updating re-renders
 * the machine's pods, so a running session is lost: the client picks the moment, and the dialog
 * says exactly what survives before they do. The server reads which release to install from its own
 * configuration; this only names the machine.
 */
export function UpdateButton({
  installationId,
  name,
  version,
}: {
  installationId: string;
  name: string;
  /** The release this dashboard offers, shown so the client knows what they are agreeing to. */
  version: string;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [requested, setRequested] = useState<string | null>(null);

  async function confirm() {
    setBusy(true);
    setError(null);
    const result = await requestUpdate(installationId);
    setBusy(false);
    if (result.status === "ok") {
      setRequested(result.version);
      setOpen(false);
    } else {
      setError(result.message);
    }
  }

  if (requested) {
    return (
      <p role="status" className="text-sm">
        Update to {requested} requested. The machine applies it at its next check, within a minute
        or so.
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
      <AlertDialog.Trigger render={<Button />}>Update to {version}</AlertDialog.Trigger>
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className="fixed inset-0 bg-black/40" />
        <AlertDialog.Popup className="bg-background fixed top-1/2 left-1/2 w-[min(32rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 space-y-4 rounded-xl border p-6 shadow-lg">
          <AlertDialog.Title className="text-lg font-semibold">
            Update {name} to {version}?
          </AlertDialog.Title>
          <AlertDialog.Description className="text-muted-foreground space-y-3 text-sm">
            <span className="block">
              Pods will restart. Work in <code className="bg-muted rounded px-1 py-0.5">/home</code>{" "}
              is kept; running sessions and anything installed outside{" "}
              <code className="bg-muted rounded px-1 py-0.5">/home</code> are lost.
            </span>
            <span className="block">
              Tell anyone working on this machine before you confirm. SSH fingerprints do not
              change. Nothing happens until the machine checks in, within a minute or so.
            </span>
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
              {busy ? "Requesting…" : `Update to ${version}`}
            </Button>
          </div>
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
