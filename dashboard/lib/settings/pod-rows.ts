import type { Pod, PodSsh, WorkspaceSettings } from "@/lib/contracts";
import type { ReportedPod } from "@/lib/installations/pods";

/**
 * How a pod shows in the list: the agent's reported state, or where it is on the way to what was
 * chosen here. "creating" also covers a pod the agent has not reported yet; "starting", "stopping"
 * and "deleting" are pods the agent still has to move to their chosen state.
 */
export type PodDisplayState =
  "creating" | "starting" | "ready" | "failed" | "stopping" | "stopped" | "deleting";

/** One line of the pod list: what was chosen (settings) joined with what the agent reported. */
export type PodRow = {
  id: string;
  /** Null for a deleting pod: it is no longer in the settings. */
  owner: string | null;
  role: string | null;
  /** The tools the pod gets: its own list, or its role's. Empty for a deleting pod. */
  tools: string[];
  /** The state chosen in the settings, deciding whether Stop or Start fits. Null: deleting. */
  desired: Pod["state"] | null;
  display: PodDisplayState;
  /** The agent's reason, only when the pod failed. */
  reason: string | null;
  /** How to reach the pod over SSH, once the agent reported it and the pod is not being deleted. */
  ssh: PodSsh | null;
};

/** What the list shows for a pod that should run, by the agent's reported state. */
const RUNNING: Record<ReportedPod["state"], PodDisplayState> = {
  creating: "creating",
  ready: "ready",
  failed: "failed",
  stopped: "starting",
};

/** The same for a pod that should be stopped. */
const STOPPED: Record<ReportedPod["state"], PodDisplayState> = {
  creating: "stopping",
  ready: "stopping",
  failed: "failed",
  stopped: "stopped",
};

/**
 * The lines of the pod list: the pods of the latest settings in their order, each joined with what
 * the agent last reported, then the pods the agent still reports but the settings no longer have
 * ("deleting", until a report without them confirms the delete). A pod the agent has not reported
 * yet is "creating" or "stopped", by its chosen state.
 */
export function podRows(
  settings: WorkspaceSettings | null,
  reported: ReportedPod[] | null,
): PodRow[] {
  const reportedById = new Map((reported ?? []).map((pod) => [pod.id, pod]));

  const chosen = (settings?.pods ?? []).map((pod): PodRow => {
    const report = reportedById.get(pod.id);
    reportedById.delete(pod.id);
    const wanted = pod.state === "running" ? RUNNING : STOPPED;
    const role = settings?.roles.find((r) => r.alias === pod.role);
    return {
      id: pod.id,
      owner: pod.owner,
      role: pod.role,
      tools: [...(pod.tools ?? role?.tools ?? [])],
      desired: pod.state,
      display: report ? wanted[report.state] : pod.state === "running" ? "creating" : "stopped",
      reason: report?.reason ?? null,
      ssh: report?.ssh ?? null,
    };
  });

  const deleting = [...reportedById.values()].map((report): PodRow => ({
    id: report.id,
    owner: null,
    role: null,
    tools: [],
    desired: null,
    display: "deleting",
    reason: report.state === "failed" ? report.reason : null,
    ssh: null,
  }));

  return [...chosen, ...deleting];
}
