"use client";

import { AlertDialog } from "@base-ui/react/alert-dialog";
import { useState } from "react";

import { Button } from "@/components/ui/button";

import { archiveInstallation } from "../actions";

/**
 * "Archive" with a confirmation dialog, for an installation whose access is revoked. The server checks
 * the role and that it is revoked; a refusal is shown in the dialog. Once archived, the page is
 * rendered again as an archived one, without this button.
 */
export function ArchiveButton({ installationId, name }: { installationId: string; name: string }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function confirm() {
    setBusy(true);
    setError(null);
    const result = await archiveInstallation(installationId);
    setBusy(false);
    if (result.status === "ok") setOpen(false);
    else setError(result.message);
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
      <AlertDialog.Trigger render={<Button variant="outline" />}>Archive</AlertDialog.Trigger>
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className="fixed inset-0 bg-black/40" />
        <AlertDialog.Popup className="bg-background fixed top-1/2 left-1/2 w-[min(28rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 space-y-4 rounded-xl border p-6 shadow-lg">
          <AlertDialog.Title className="text-lg font-semibold">Archive {name}?</AlertDialog.Title>
          <AlertDialog.Description className="text-muted-foreground text-sm">
            It leaves the installations list and the installation switcher, and its pages become
            read-only. Nothing is deleted: its settings history and audit log stay. You can restore
            it from its own page: Show archived, on the list, leads back to it.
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
              {busy ? "Archiving…" : "Archive"}
            </Button>
          </div>
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
