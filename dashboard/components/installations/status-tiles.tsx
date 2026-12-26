import { CircleCheck, CircleX, ShieldAlert } from "lucide-react";

import { ApplyStatus, type ApplyStatusProps } from "@/components/installations/apply-status";
import { StateBadge } from "@/components/installations/state-badge";
import type { DisplayState } from "@/lib/installation-state";
import type { InstallationReleaseView } from "@/lib/installations/release";
import type { Selfcheck } from "@/lib/installations/summarize-selfcheck";

const LINK = "text-primary font-medium underline-offset-4 hover:underline";

/**
 * How an installation is, in four tiles at the top of its Overview page: the machine, its settings,
 * its release and its self-check. Each says the one thing to know and, where the page has more
 * below (the release block, the self-check table), links to it. Like the sections they point to,
 * the tiles show what the machine's agent said: nothing here is verified by the dashboard.
 */
export function StatusTiles({
  state,
  mode,
  lastSeen,
  lastSeenAt,
  apply,
  applyMessage,
  release,
  agentVersion,
  chartVersion,
  selfcheck,
}: {
  state: DisplayState;
  /** The mode as shown ("Workspaces"). */
  mode: string;
  /** When the machine was last seen, as shown ("2 minutes ago"), and the time itself. */
  lastSeen: string;
  lastSeenAt: string | null;
  apply: ApplyStatusProps;
  /** The agent's own words about a failure to apply, shown in full under the status. */
  applyMessage: string | null;
  release: InstallationReleaseView;
  agentVersion: string | null;
  chartVersion: string | null;
  /** The self-check of the latest report, or null when no report has one. */
  selfcheck: Selfcheck | null;
}) {
  return (
    <section aria-label="Status" className="grid max-w-5xl gap-3 sm:grid-cols-2 xl:grid-cols-4">
      <Tile title="Machine">
        <StateBadge state={state} />
        <p className="text-muted-foreground">
          Last seen <time dateTime={lastSeenAt ?? undefined}>{lastSeen.toLowerCase()}</time>
        </p>
        <p className="text-muted-foreground">{mode} mode</p>
      </Tile>

      <Tile title="Settings">
        <ApplyStatus {...apply} />
        {applyMessage ? <p className="text-muted-foreground break-words">{applyMessage}</p> : null}
      </Tile>

      <Tile title="Release">
        <p className="font-medium">{release.running ?? "Not reported"}</p>
        <p>
          {release.pending ? (
            `Update to ${release.pending.version} requested`
          ) : release.behind && release.offered ? (
            <a href="#release-heading" className={LINK}>
              Update to {release.offered} available
            </a>
          ) : release.offered === null ? (
            <span className="text-muted-foreground">No release offered</span>
          ) : (
            <span className="text-muted-foreground">Up to date</span>
          )}
        </p>
        <p className="text-muted-foreground">
          Agent {agentVersion ?? "–"} · Chart {chartVersion ?? "–"}
        </p>
      </Tile>

      <Tile title="Self-check">
        {selfcheck === null ? (
          <p className="text-muted-foreground">Not reported yet</p>
        ) : (
          <>
            <p className="flex items-center gap-1.5 font-medium tabular-nums">
              {selfcheck.failed > 0 ? (
                <CircleX aria-hidden="true" className="text-destructive size-4 shrink-0" />
              ) : (
                <CircleCheck aria-hidden="true" className="size-4 shrink-0" />
              )}
              {selfcheck.passed} passed, {selfcheck.failed} failed
            </p>
            {selfcheck.lockdown_enabled ? null : (
              <p className="flex items-center gap-1.5 font-medium">
                <ShieldAlert aria-hidden="true" className="text-destructive size-4 shrink-0" />
                Network lockdown is OFF
              </p>
            )}
            <p className="text-muted-foreground">
              Reported by the agent.{" "}
              <a href="#selfcheck-heading" className={LINK}>
                See the checks
              </a>
            </p>
          </>
        )}
      </Tile>
    </section>
  );
}

function Tile({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5 rounded-xl border p-4 text-sm">
      <h2 className="text-muted-foreground text-xs font-medium">{title}</h2>
      {children}
    </div>
  );
}
