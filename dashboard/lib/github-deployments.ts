import type { PreviewReason, PreviewState } from "@/lib/contracts";
import { previewLogsUrl } from "@/lib/previews";

// A preview's GitHub deployment (docs/specs/previews.md §4.6): which call to make next, from the
// preview's row, whether it is wanted now, and what was last posted. Pure, so the rules are tested
// without GitHub or a database.
//
// What was posted is kept on the row as `<generation>:<state>` (`github_status_posted`): `pending`
// once the generation's deployment is created, then the states GitHub shows. Each state is posted
// once per generation, and a generation never goes back to `in_progress` once it succeeded or failed.

export type DeploymentState = "in_progress" | "success" | "failure" | "inactive";

/** What the next call needs from a preview row. */
export type DeploymentRow = {
  generation: number;
  deploymentId: number | null;
  /** `github_status_posted`: `<generation>:<state>`, or null before any. */
  posted: string | null;
  agentState: PreviewState | null;
  agentGeneration: number | null;
  agentReason: PreviewReason | null;
  agentStep: number | null;
};

export type DeploymentCall =
  | { kind: "create"; generation: number }
  | {
      kind: "status";
      deploymentId: number;
      generation: number;
      state: DeploymentState;
      environmentUrl?: string;
      logUrl?: string;
      description: string;
    };

/** Why a preview failed, as GitHub shows it (at most 140 characters). */
const FAILURES: Record<PreviewReason, string> = {
  no_config: "No podded.yaml",
  invalid_config: "Invalid podded.yaml",
  clone_failed: "Could not fetch the pull request",
  not_in_role: "The repository is not in the preview's role",
  tool_missing: "A tool podded.yaml needs is not in the role",
  setup_failed: "A setup command failed",
  start_failed: "The start command failed",
  healthcheck_failed: "The healthcheck did not answer",
  out_of_memory: "Out of memory",
  no_capacity: "No room on the machine",
  tunnel_missing: "The tunnel is not set up",
  unknown: "The preview failed",
};

function failure(reason: PreviewReason | null, step: number | null): string {
  if (reason === "setup_failed" && step) return `Setup command ${step} failed`;
  return FAILURES[reason ?? "unknown"];
}

function parsePosted(posted: string | null): { generation: number; state: string } | null {
  const match = /^(\d+):([a-z_]+)$/.exec(posted ?? "");
  return match ? { generation: Number(match[1]), state: match[2] } : null;
}

/**
 * The next call for a preview's deployment, or null when GitHub already shows what it should.
 * `wanted`: the preview's entry in the wanted list (its hostname under the settings' domain), or
 * null when it is not wanted (closed, draft, expired, stopped, queued, or no longer in the settings).
 */
export function nextDeploymentCall(
  row: DeploymentRow,
  wanted: { hostname: string } | null,
): DeploymentCall | null {
  const posted = parsePosted(row.posted);

  if (!wanted) {
    if (row.deploymentId === null || !posted || posted.state === "inactive") return null;
    return {
      kind: "status",
      deploymentId: row.deploymentId,
      generation: posted.generation,
      state: "inactive",
      description: "Preview removed",
    };
  }

  // A new generation, or wanted again after being removed: a new deployment.
  if (
    row.deploymentId === null ||
    !posted ||
    posted.generation !== row.generation ||
    posted.state === "inactive"
  ) {
    return { kind: "create", generation: row.generation };
  }

  const status = {
    kind: "status" as const,
    deploymentId: row.deploymentId,
    generation: row.generation,
  };
  const logUrl = previewLogsUrl(wanted.hostname);
  // A new deployment shows in_progress first, whatever the agent reports (§4.6).
  if (posted.state === "pending") {
    return { ...status, state: "in_progress", description: "Starting the preview" };
  }
  // A report about an older generation says nothing of this one.
  const agentState = row.agentGeneration === row.generation ? row.agentState : null;

  if (agentState === "running") {
    if (posted.state === "success") return null;
    return {
      ...status,
      state: "success",
      environmentUrl: `https://${wanted.hostname}`,
      logUrl,
      description: "Preview running",
    };
  }
  if (agentState === "failed") {
    if (posted.state === "failure") return null;
    return {
      ...status,
      state: "failure",
      logUrl,
      description: failure(row.agentReason, row.agentStep),
    };
  }
  return null;
}

/** What `github_status_posted` holds once a call is made. */
export function postedAfter(call: DeploymentCall): string {
  return call.kind === "create" ? `${call.generation}:pending` : `${call.generation}:${call.state}`;
}
