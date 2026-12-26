"use client";

import { AlertDialog } from "@base-ui/react/alert-dialog";
import { useState } from "react";

import { Button } from "@/components/ui/button";

import { revokeInstallation } from "../actions";

/**
 * "Revoke access" with a confirmation dialog. Revoking stops the machine's agent key working, so it
 * is never one click. The server checks the role; a refusal is shown in the dialog.
 */
export function RevokeButton({ installationId, name }: { installationId: string; name: string }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [revoked, setRevoked] = useState(false);

  async function confirm() {
    setBusy(true);
    setError(null);
    const result = await revokeInstallation(installationId);
    setBusy(false);
    if (result.status === "ok") {
      setRevoked(true);
      setOpen(false);
    } else {
      setError(result.message);
    }
  }

  return (
    <>
      <AlertDialog.Root
        open={open}
        onOpenChange={(next) => {
          if (busy) return;
          setOpen(next);
          if (!next) setError(null);
        }}
      >
        <AlertDialog.Trigger render={<Button variant="destructive" />}>
          Revoke access
        </AlertDialog.Trigger>
        <AlertDialog.Portal>
          <AlertDialog.Backdrop className="fixed inset-0 bg-black/40" />
          <AlertDialog.Popup className="bg-background fixed top-1/2 left-1/2 w-[min(28rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 space-y-4 rounded-xl border p-6 shadow-lg">
            <AlertDialog.Title className="text-lg font-semibold">
              Revoke access for {name}?
            </AlertDialog.Title>
            <AlertDialog.Description className="text-muted-foreground text-sm">
              The agent on this machine stops receiving settings and can no longer report status.
              Any unused enrollment token is cancelled. This cannot be undone: to connect the
              machine again, add a new installation.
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
              <Button variant="destructive" onClick={confirm} disabled={busy}>
                {busy ? "Revoking…" : "Revoke access"}
              </Button>
            </div>
          </AlertDialog.Popup>
        </AlertDialog.Portal>
      </AlertDialog.Root>
      {revoked ? (
        <p role="status" className="text-muted-foreground self-center text-sm">
          Access revoked.
        </p>
      ) : null}
    </>
  );
}
