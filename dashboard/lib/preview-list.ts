import type { PreviewReason, Previews, PreviewState } from "@/lib/contracts";
import { type PreviewRow, previewLogsUrl, repoNameOf, wantedPreviews } from "@/lib/previews";

// The live list of the Previews page (docs/specs/previews.md §8.3): each preview row as the page
// shows it. The state shown is derived from the pull request, the settings and what the agent last
// reported, by the same rules as the wanted list the agent gets, so the two never disagree.

/** What the page shows a preview as (spec §8.1). */
export type PreviewDisplayState =
  "queued" | "starting" | "running" | "failed" | "expired" | "stopped" | "closed";

/** A preview row with its pull request's metadata and what the agent last reported. */
export type PreviewListRow = PreviewRow & {
  pr_title: string;
  head_branch: string;
  opened_at: string;
  agent_state: PreviewState | null;
  agent_reason: PreviewReason | null;
  agent_step: number | null;
  agent_generation: number | null;
};

export type ListedPreview = {
  id: string;
  /** GitHub's `owner/name`. */
  repo: string;
  prNumber: number;
  prUrl: string;
  title: string;
  branch: string;
  shortSha: string;
  state: PreviewDisplayState;
  /**
   * What the state does not say on its own: a `closed` pull request that is a draft, or a `stopped`
   * preview no user stopped (its repository is out of the previews settings, or the GitHub App is
   * suspended or uninstalled). Null otherwise.
   */
  note: "draft" | "repo_off" | "github_off" | null;
  /** What the agent said is wrong with the current generation: why it failed, or `tunnel_missing`. */
  reason: PreviewReason | null;
  /** Which setup command failed, with `setup_failed`. */
  step: number | null;
  /** Where reviewers open it: only while it runs. */
  url: string | null;
  /** Its log, served by the preview itself: once the agent runs the current generation. */
  logsUrl: string | null;
  openedAt: string;
  lastPushAt: string;
  canRebuild: boolean;
  canStop: boolean;
};

const DAY_MS = 24 * 60 * 60 * 1000;

/** Every preview of an installation, most recently pushed first. */
export function listPreviews(
  rows: PreviewListRow[],
  settings: Previews | undefined,
  now: Date,
): ListedPreview[] {
  const wanted = new Map(
    wantedPreviews(rows, settings, now).previews.map((preview) => [preview.id, preview.hostname]),
  );
  const covered = new Set(settings?.repos.map((repo) => repo.url.toLowerCase()) ?? []);
  const oldest = settings ? now.getTime() - settings.ttlDays * DAY_MS : -Infinity;

  return [...rows]
    .sort((a, b) => Date.parse(b.last_push_at) - Date.parse(a.last_push_at))
    .map((row) => {
      const hostname = wanted.get(row.id);
      const reported =
        hostname !== undefined &&
        row.agent_state !== null &&
        row.agent_generation === row.generation
          ? row.agent_state
          : null;

      let state: PreviewDisplayState;
      if (row.pr_state !== "open") state = "closed";
      else if (row.stopped_by_user || row.suspended || !covered.has(row.repo_url))
        state = "stopped";
      else if (Date.parse(row.last_push_at) <= oldest) state = "expired";
      else if (hostname === undefined) state = "queued";
      else state = reported ?? "starting";

      const note =
        row.pr_state === "draft"
          ? "draft"
          : state !== "stopped" || row.stopped_by_user
            ? null
            : row.suspended
              ? "github_off"
              : "repo_off";
      const logsUrl = hostname !== undefined && reported !== null ? previewLogsUrl(hostname) : null;
      const repo = repoNameOf(row.repo_url);
      const open = state !== "closed" && state !== "expired";

      return {
        id: row.id,
        repo,
        prNumber: row.pr_number,
        prUrl: `https://github.com/${repo}/pull/${row.pr_number}`,
        title: row.pr_title,
        branch: row.head_branch,
        shortSha: row.head_sha.slice(0, 7),
        state,
        note,
        reason: reported !== null ? row.agent_reason : null,
        step: reported !== null ? row.agent_step : null,
        url: state === "running" ? `https://${hostname}` : null,
        logsUrl,
        openedAt: row.opened_at,
        lastPushAt: row.last_push_at,
        canRebuild: open && !row.suspended && covered.has(row.repo_url),
        canStop: open && state !== "stopped",
      };
    });
}

/**
 * The tunnel as the agent sees it (spec §8.2): there is no report of its own, so it is read from the
 * previews. `missing` once any preview the agent runs says so, `ok` once one runs without saying so,
 * `unknown` while none runs.
 */
export function tunnelState(previews: readonly ListedPreview[]): "ok" | "missing" | "unknown" {
  if (previews.some((preview) => preview.reason === "tunnel_missing")) return "missing";
  if (previews.some((preview) => preview.state === "running")) return "ok";
  return "unknown";
}
