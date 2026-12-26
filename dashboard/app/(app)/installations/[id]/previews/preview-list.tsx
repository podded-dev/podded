"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { Button } from "@/components/ui/button";
import type { PreviewReason } from "@/lib/contracts";
import { formatLastSeen } from "@/lib/installations/format";
import type { ListedPreview, PreviewDisplayState } from "@/lib/preview-list";
import { cn } from "@/lib/utils";

import { rebuild, stop } from "./actions";

const STATES: Record<PreviewDisplayState, { label: string; className: string }> = {
  queued: { label: "Queued", className: "border-dashed text-muted-foreground" },
  starting: { label: "Starting", className: "border-border text-foreground" },
  running: { label: "Running", className: "border-border text-foreground" },
  failed: { label: "Failed", className: "border-destructive/40 bg-destructive/10 text-foreground" },
  expired: { label: "Expired", className: "border-dashed text-muted-foreground" },
  stopped: { label: "Stopped", className: "border-dashed text-muted-foreground" },
  closed: { label: "Closed", className: "border-dashed text-muted-foreground" },
};

/** The agent's reason words (Contract 2) as a person reads them. */
const REASONS: Record<PreviewReason, string> = {
  no_config: "No podded.yaml",
  invalid_config: "Invalid podded.yaml",
  clone_failed: "Could not fetch the pull request",
  not_in_role: "Repository not in the role",
  tool_missing: "A tool podded.yaml needs is not in the role",
  setup_failed: "Setup command failed",
  start_failed: "Start command failed",
  healthcheck_failed: "Healthcheck did not answer",
  out_of_memory: "Out of memory",
  no_capacity: "No room on the machine",
  tunnel_missing: "Tunnel not set up",
  unknown: "Unknown failure",
};

/** What a state does not say on its own (see ListedPreview.note). */
const NOTES = {
  draft: "Draft pull request",
  repo_off: "Repository not in the previews settings",
  github_off: "GitHub App suspended or removed",
} as const;

function reasonText(reason: PreviewReason, step: number | null): string {
  return reason === "setup_failed" && step ? `Setup command ${step} failed` : REASONS[reason];
}

/**
 * The live list of an installation's previews (spec §8.3). Rebuild and Stop are for owners and
 * admins; each goes through a server action that checks it again and writes the audit log.
 */
export function PreviewList({
  installationId,
  previews,
  canManage,
  now,
}: {
  installationId: string;
  previews: ListedPreview[];
  canManage: boolean;
  /** The server's time when the page was rendered, so ages read the same on both sides. */
  now: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function act(action: typeof rebuild, previewId: string) {
    setError(null);
    startTransition(async () => {
      const result = await action(installationId, previewId);
      if (result.status === "error") setError(result.message);
      else router.refresh();
    });
  }

  if (previews.length === 0) {
    return (
      <p className="text-muted-foreground text-sm">
        No pull request has a preview yet. One opened on a repository with previews gets one within
        a minute.
      </p>
    );
  }

  const at = new Date(now);
  return (
    <div className="space-y-3">
      {error ? (
        <p role="alert" className="text-destructive text-sm">
          {error}
        </p>
      ) : null}
      <div className="overflow-x-auto rounded-xl border">
        <table className="w-full text-sm">
          <thead className="text-muted-foreground text-left text-xs">
            <tr className="border-b">
              <th className="px-3 py-2 font-medium">Pull request</th>
              <th className="px-3 py-2 font-medium">Branch</th>
              <th className="px-3 py-2 font-medium">State</th>
              <th className="px-3 py-2 font-medium">Links</th>
              <th className="px-3 py-2 font-medium">Age</th>
              <th className="px-3 py-2 font-medium">Last push</th>
              {canManage ? (
                <th className="px-3 py-2 font-medium">
                  <span className="sr-only">Actions</span>
                </th>
              ) : null}
            </tr>
          </thead>
          <tbody className="divide-y">
            {previews.map((preview) => {
              const { label, className } = STATES[preview.state];
              return (
                <tr key={preview.id} data-preview={preview.id} className="align-top">
                  <td className="px-3 py-2">
                    <div className="text-muted-foreground text-xs">{preview.repo}</div>
                    <a href={preview.prUrl} className="underline-offset-2 hover:underline">
                      #{preview.prNumber} {preview.title}
                    </a>
                  </td>
                  <td className="px-3 py-2">
                    <div className="font-mono text-xs break-all">{preview.branch}</div>
                    <div className="text-muted-foreground font-mono text-xs">
                      {preview.shortSha}
                    </div>
                  </td>
                  <td className="px-3 py-2">
                    <span
                      data-state={preview.state}
                      className={cn(
                        "inline-flex rounded-md border px-2 py-0.5 text-xs font-medium",
                        className,
                      )}
                    >
                      {label}
                    </span>
                    {preview.note ? (
                      <div className="text-muted-foreground mt-1 text-xs">
                        {NOTES[preview.note]}
                      </div>
                    ) : null}
                    {preview.reason ? (
                      <div className="text-muted-foreground mt-1 text-xs">
                        {reasonText(preview.reason, preview.step)}
                      </div>
                    ) : null}
                  </td>
                  <td className="space-x-3 px-3 py-2 whitespace-nowrap">
                    {preview.url ? (
                      <a href={preview.url} className="underline underline-offset-2">
                        Open
                      </a>
                    ) : null}
                    {preview.logsUrl ? (
                      <a href={preview.logsUrl} className="underline underline-offset-2">
                        Logs
                      </a>
                    ) : null}
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap">
                    {formatLastSeen(preview.openedAt, at)}
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap">
                    {formatLastSeen(preview.lastPushAt, at)}
                  </td>
                  {canManage ? (
                    <td className="space-x-2 px-3 py-2 text-right whitespace-nowrap">
                      {preview.canRebuild ? (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={pending}
                          onClick={() => act(rebuild, preview.id)}
                          aria-label={`Rebuild the preview of #${preview.prNumber}`}
                        >
                          Rebuild
                        </Button>
                      ) : null}
                      {preview.canStop ? (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={pending}
                          onClick={() => act(stop, preview.id)}
                          aria-label={`Stop the preview of #${preview.prNumber}`}
                        >
                          Stop
                        </Button>
                      ) : null}
                    </td>
                  ) : null}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
