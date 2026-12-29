"use client";

import { TriangleAlert } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { diffStoredSettings, listsOf } from "@/lib/settings/stored";

import { restoreSettings } from "./actions";
import type { VersionRow } from "./summarize-versions";

type Step = { name: "list" } | { name: "confirming" | "restoring"; row: VersionRow };

/** "2 Nov 2026, 14:05 UTC": in UTC on purpose, so the server and the browser render the same text. */
function formatSavedAt(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Unknown date";
  const text = date.toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "UTC",
  });
  return `${text} UTC`;
}

/**
 * Every settings version of an installation, newest first (`rows` come from summarizeVersions). An
 * older version can be restored: a confirmation lists what it changes against the current settings
 * and warns about model downloads, then the server saves it as a NEW version. History itself is
 * never edited, so there is no way to delete or change a row here. Each version opens to its whole
 * settings, also on an archived installation, whose editors are off.
 */
export function HistoryList({
  installationId,
  rows,
}: {
  installationId: string;
  rows: readonly VersionRow[];
}) {
  const [step, setStep] = useState<Step>({ name: "list" });
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ restored: number; created: number } | null>(null);

  const latest = rows[0];
  const base = latest?.version ?? null;

  async function confirm(row: VersionRow) {
    setStep({ name: "restoring", row });
    const result = await restoreSettings(installationId, row.version, base);
    if (result.status === "ok") {
      setDone({ restored: row.version, created: result.version });
      setError(null);
    } else {
      setError(result.message);
    }
    setStep({ name: "list" });
  }

  if (step.name !== "list") {
    const { row } = step;
    const comparison =
      latest?.settings && row.settings ? diffStoredSettings(latest.settings, row.settings) : null;
    const restoring = step.name === "restoring";
    return (
      <section aria-labelledby="restore-heading" className="max-w-2xl space-y-4">
        <h2 id="restore-heading" className="text-lg font-semibold">
          Restore version {row.version}?
        </h2>
        <p className="text-muted-foreground text-sm">
          This saves the settings of version {row.version} as a new version. Nothing in the history
          is changed or deleted.
        </p>
        {comparison ? (
          <ul className="list-disc space-y-1 pl-5 text-sm">
            {comparison.changes.length > 0 ? (
              comparison.changes.map((change) => <li key={change}>{change}</li>)
            ) : (
              <li>The order of the {row.settings ? listsOf(row.settings) : "settings"} changes.</li>
            )}
          </ul>
        ) : (
          <p className="text-sm">The current settings cannot be compared with this version.</p>
        )}
        {comparison && comparison.requiresDownload.length > 0 ? (
          <p className="flex items-start gap-2 rounded-xl border p-3 text-sm">
            <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
            <span>
              This downloads a new model on the machine ({comparison.requiresDownload.join(", ")}).
              It can take a while and uses disk space and bandwidth.
            </span>
          </p>
        ) : null}
        <div className="flex gap-2">
          <Button disabled={restoring} onClick={() => confirm(row)}>
            {restoring ? "Restoring…" : "Confirm and restore"}
          </Button>
          <Button variant="outline" disabled={restoring} onClick={() => setStep({ name: "list" })}>
            Cancel
          </Button>
        </div>
      </section>
    );
  }

  return (
    <div className="space-y-4">
      {error ? (
        <p role="alert" className="text-destructive text-sm">
          {error}
        </p>
      ) : null}
      {done ? (
        <p role="status" className="text-sm">
          Restored version {done.restored} as new version {done.created}. The agent picks it up
          within a minute.
        </p>
      ) : null}
      <div id="versions" className="overflow-x-auto rounded-xl border">
        <table className="w-full text-left text-sm">
          <thead className="text-muted-foreground border-b text-xs">
            <tr>
              <th scope="col" className="px-4 py-2.5 font-medium">
                Version
              </th>
              <th scope="col" className="px-4 py-2.5 font-medium">
                Saved
              </th>
              <th scope="col" className="px-4 py-2.5 font-medium">
                By
              </th>
              <th scope="col" className="px-4 py-2.5 font-medium">
                Changes
              </th>
              <th scope="col" className="px-4 py-2.5 font-medium">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {rows.map((row) => (
              <tr key={row.version}>
                <th scope="row" className="px-4 py-3 font-medium whitespace-nowrap tabular-nums">
                  v{row.version}
                  {row.isLatest ? (
                    <>
                      {" "}
                      <span className="text-muted-foreground ml-1 text-xs font-normal">
                        current
                      </span>
                    </>
                  ) : null}
                </th>
                <td className="text-muted-foreground px-4 py-3 whitespace-nowrap">
                  <time dateTime={row.createdAt}>{formatSavedAt(row.createdAt)}</time>
                </td>
                <td className="px-4 py-3">{row.author ?? "Unknown"}</td>
                <td className="px-4 py-3">
                  {row.summary}
                  {row.settings ? (
                    <details className="mt-1">
                      <summary className="text-muted-foreground cursor-pointer text-xs">
                        Settings of version {row.version}
                      </summary>
                      <pre className="bg-muted mt-2 max-h-96 max-w-2xl overflow-auto rounded-lg p-3 font-mono text-xs">
                        {JSON.stringify(row.settings, null, 2)}
                      </pre>
                    </details>
                  ) : null}
                </td>
                <td className="px-4 py-3 text-right">
                  {!row.isLatest && row.settings ? (
                    <Button
                      variant="outline"
                      size="sm"
                      aria-label={`Restore version ${row.version}`}
                      onClick={() => {
                        setDone(null);
                        setError(null);
                        setStep({ name: "confirming", row });
                      }}
                    >
                      Restore
                    </Button>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
