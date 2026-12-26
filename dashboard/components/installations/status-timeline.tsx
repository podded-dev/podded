import type { StatusReportEntry } from "@/lib/installations/detail";

const STATE_LABEL = { applying: "Applying", ok: "OK", error: "Error" } as const;

/** "6 Nov 2026, 22:30 UTC": UTC on purpose, so the server and the browser render the same text. */
export function formatReportedAt(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Unknown time";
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

/** The latest status reports, newest first, as the agent sent them. */
export function StatusTimeline({ reports }: { reports: readonly StatusReportEntry[] }) {
  return (
    <section aria-labelledby="timeline-heading" className="space-y-3">
      <h2 id="timeline-heading" className="text-lg font-semibold">
        Recent status reports
      </h2>
      {reports.length === 0 ? (
        <p className="text-muted-foreground text-sm">No status reports yet.</p>
      ) : (
        <ol className="divide-y rounded-xl border text-sm">
          {reports.map((report) => (
            <li
              key={report.id}
              className="flex flex-wrap items-baseline gap-x-4 gap-y-1 px-4 py-2.5"
            >
              <time dateTime={report.reportedAt} className="text-muted-foreground tabular-nums">
                {formatReportedAt(report.reportedAt)}
              </time>
              <span className="font-medium">{STATE_LABEL[report.state]}</span>
              <span className="tabular-nums">
                {report.appliedVersion === null
                  ? "No version applied"
                  : `v${report.appliedVersion}`}
              </span>
              {report.error ? (
                <span className="text-muted-foreground">
                  {report.error.code}
                  {report.error.message ? `: ${report.error.message}` : ""}
                </span>
              ) : null}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
