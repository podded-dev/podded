import Link from "next/link";

import { RowActions } from "@/components/installations/row-actions";
import { StateBadge } from "@/components/installations/state-badge";
import { CountBadge } from "@/components/shell/count-badge";
import type { AttentionCounts } from "@/lib/installations/attention";
import { formatLastSeen } from "@/lib/installations/format";
import { getDisplayState } from "@/lib/installation-state";
import type { InstallationRow } from "@/lib/installations/row";

const formatVersion = (value: number | null) => (value === null ? "–" : `v${value}`);

const problemsLabel = (count: number) =>
  count === 1 ? "1 thing needs your attention" : `${count} things need your attention`;

/**
 * The installations given, in that order (the page passes newest first), each with how many problems
 * its Overview lists (`attention`, by installation id). An archived one is marked.
 */
export function InstallationsTable({
  rows,
  attention,
  now,
}: {
  rows: InstallationRow[];
  attention: Readonly<Record<string, AttentionCounts>>;
  now: Date;
}) {
  return (
    <div className="overflow-x-auto rounded-xl border">
      <table className="w-full text-left text-sm">
        <thead className="text-muted-foreground border-b text-xs">
          <tr>
            <th scope="col" className="px-4 py-2.5 font-medium">
              Name
            </th>
            <th scope="col" className="px-4 py-2.5 font-medium">
              State
            </th>
            <th scope="col" className="px-4 py-2.5 font-medium">
              Last seen
            </th>
            <th scope="col" className="px-4 py-2.5 font-medium">
              Applied / saved
            </th>
            <th scope="col" className="px-4 py-2.5 font-medium">
              Agent
            </th>
            <th scope="col" className="w-12 px-2 py-2.5">
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody className="divide-y">
          {rows.map((row) => (
            <tr key={row.id}>
              <th scope="row" className="px-4 py-3 font-medium whitespace-nowrap">
                <Link
                  href={`/installations/${row.id}`}
                  className="underline-offset-4 hover:underline focus-visible:underline"
                >
                  {row.name}
                </Link>
                {row.archived_at ? (
                  <>
                    {" "}
                    <span className="text-muted-foreground ml-1 rounded-md border border-dashed px-2 py-0.5 text-xs font-medium">
                      Archived
                    </span>
                  </>
                ) : null}
                {attention[row.id]?.problems > 0 ? (
                  <span className="ml-2 inline-flex align-middle">
                    <CountBadge
                      count={attention[row.id].problems}
                      label={problemsLabel(attention[row.id].problems)}
                    />
                  </span>
                ) : null}
              </th>
              <td className="px-4 py-3">
                <StateBadge state={getDisplayState(row, now)} />
              </td>
              <td className="text-muted-foreground px-4 py-3 whitespace-nowrap">
                <time
                  dateTime={row.last_seen_at ?? undefined}
                  title={row.last_seen_at ?? undefined}
                >
                  {formatLastSeen(row.last_seen_at, now)}
                </time>
              </td>
              <td className="px-4 py-3 whitespace-nowrap tabular-nums">
                {formatVersion(row.applied_version)} / {formatVersion(row.desired_version)}
              </td>
              <td className="text-muted-foreground px-4 py-3 whitespace-nowrap">
                {row.agent_version ?? "–"}
              </td>
              <td className="px-2 py-2 text-right">
                <RowActions
                  installationId={row.id}
                  name={row.name}
                  archived={row.archived_at !== null}
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
