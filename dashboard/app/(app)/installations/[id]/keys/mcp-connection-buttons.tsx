"use client";

import { AlertDialog } from "@base-ui/react/alert-dialog";
import { useState } from "react";

import { InstallCommandBox } from "@/app/(app)/installations/new/install-command-box";
import { Button } from "@/components/ui/button";
import { formatUtcDateTime } from "@/lib/installations/format";

import { makeConnectLink, removeMcpToken } from "./actions";

/**
 * Make a connect link for a pod (#347, ADR 20) and show it, once: the link's token exists nowhere else,
 * so it is gone when the page is left. It is in the address's fragment, which a browser sends to no
 * server; whoever holds the link may give the pod's tokens, so it is sent to the pod's developer only.
 */
export function ConnectLinkButton({
  installationId,
  podId,
  owner,
}: {
  installationId: string;
  podId: string;
  owner: string;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [link, setLink] = useState<{ url: string; expiresAt: string } | null>(null);

  async function make() {
    setBusy(true);
    setError(null);
    const result = await makeConnectLink(installationId, podId);
    setBusy(false);
    if (result.status === "ok") {
      setLink({
        url: `${window.location.origin}/connect#${result.token}`,
        expiresAt: result.expiresAt,
      });
    } else {
      setError(result.message);
    }
  }

  return (
    <div className="space-y-2">
      <Button
        variant="outline"
        size="sm"
        onClick={make}
        disabled={busy}
        aria-label={`Make a connect link for ${podId}`}
      >
        {busy ? "Making…" : link ? "Make another link" : "Make a connect link"}
      </Button>
      {error ? (
        <p role="alert" className="text-destructive text-sm">
          {error}
        </p>
      ) : null}
      {link ? (
        <div className="space-y-1.5">
          <p className="text-sm">
            Send this link to {owner}, and to nobody else: whoever opens it gives this pod&apos;s
            tokens. It is shown once, works once, and expires on {formatUtcDateTime(link.expiresAt)}
            .
          </p>
          <InstallCommandBox command={link.url} label={`Copy the connect link for ${podId}`} />
        </div>
      ) : null}
    </div>
  );
}

/**
 * Remove a pod's token for an MCP server, behind a dialog: the machine takes it off the relay at its
 * next poll, but the service still accepts it until its owner revokes it there.
 */
export function RemoveMcpTokenButton({
  installationId,
  podId,
  server,
  title,
}: {
  installationId: string;
  podId: string;
  server: string;
  /** How the service is called: "Linear". */
  title: string;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function remove() {
    setBusy(true);
    setError(null);
    const result = await removeMcpToken(installationId, podId, server);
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
      <AlertDialog.Trigger
        render={
          <Button
            variant="outline"
            size="sm"
            aria-label={`Remove the ${title} token of ${podId}`}
          />
        }
      >
        Remove
      </AlertDialog.Trigger>
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className="fixed inset-0 bg-black/40" />
        <AlertDialog.Popup className="bg-background fixed top-1/2 left-1/2 w-[min(32rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 space-y-4 rounded-xl border p-6 shadow-lg">
          <AlertDialog.Title className="text-lg font-semibold">
            Remove the {title} token of {podId}?
          </AlertDialog.Title>
          <AlertDialog.Description className="text-muted-foreground space-y-3 text-sm">
            <span className="block">
              The machine takes it off at its next poll: the agent in this pod can then no longer
              use {title}, until its developer connects again through a new link.
            </span>
            <span className="block">
              Removing it from Podded does not revoke it at {title}: if it leaked, its owner revokes
              it there.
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
            <Button onClick={remove} disabled={busy}>
              {busy ? "Removing…" : "Remove"}
            </Button>
          </div>
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
