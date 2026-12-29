"use client";

import { Archive } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { formatUtcDateTime } from "@/lib/installations/format";

import { restoreInstallation } from "../actions";

/**
 * Any page of an archived installation: marked as archived, with the way back to the list, and
 * read-only. The disabled fieldset turns off every button and field of the page at once, whatever the
 * page is; links and disclosures still work. It is what the page shows, not what protects the
 * installation: the server refuses every write to an archived one.
 */
export function ArchivedInstallation({
  installationId,
  archivedAt,
  children,
}: {
  installationId: string;
  archivedAt: string;
  children: React.ReactNode;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function restore() {
    setBusy(true);
    setError(null);
    const result = await restoreInstallation(installationId);
    setBusy(false);
    if (result.status === "error") setError(result.message);
  }

  return (
    <>
      <div className="bg-muted/50 mb-6 flex flex-wrap items-center gap-3 rounded-xl border p-4">
        <Archive aria-hidden="true" className="text-muted-foreground size-4 shrink-0" />
        <p role="status" className="min-w-0 flex-1 text-sm">
          <strong className="font-medium">Archived on {formatUtcDateTime(archivedAt)}.</strong> This
          installation is read-only: its history stays, and nothing on this page can be changed.
        </p>
        <Button variant="outline" size="sm" onClick={restore} disabled={busy}>
          {busy ? "Restoring…" : "Restore to the list"}
        </Button>
        {error ? (
          <p role="alert" className="text-destructive w-full text-sm">
            {error}
          </p>
        ) : null}
      </div>
      <fieldset disabled className="min-w-0">
        {children}
      </fieldset>
    </>
  );
}
