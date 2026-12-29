import type { InstallationMode, StatusState } from "@/lib/contracts";
import type { StoredInstallationState } from "@/lib/installation-state";
import type { ReportedPod } from "@/lib/installations/pods";
import type { Selfcheck } from "@/lib/installations/summarize-selfcheck";

export type StatusReportEntry = {
  id: number;
  reportedAt: string;
  appliedVersion: number | null;
  state: StatusState;
  error: { code: string; message?: string } | null;
};

/** Everything the installation detail page shows. */
export type InstallationDetail = {
  installation: {
    id: string;
    name: string;
    state: StoredInstallationState;
    applied_version: number | null;
    agent_version: string | null;
    chart_version: string | null;
    last_seen_at: string | null;
    /** The chat address an administrator entered, or null. Only for the dashboard. */
    chat_url: string | null;
    /** What the installation runs (`installationMode`); null until its machine has reported. */
    mode: InstallationMode | null;
    /** The pods as the agent last reported them (workspace mode), or null until reported. */
    pods: ReportedPod[] | null;
    /** The release package the machine runs, as its agent reports it; null until reported. */
    release_version: string | null;
    /** The release chosen for this machine (ADR 9), and when; null when none was. */
    target_release_version: string | null;
    target_release_at: string | null;
    /** When its access was revoked, or null. Only then can it be archived. */
    revoked_at: string | null;
    /** When it was archived, or null. */
    archived_at: string | null;
  };
  /** The newest settings version saved, or null when none was. */
  desiredVersion: number | null;
  /** The last status reports, newest first. */
  timeline: StatusReportEntry[];
  /** The self-check of the newest report, or null. */
  selfcheck: Selfcheck | null;
};
