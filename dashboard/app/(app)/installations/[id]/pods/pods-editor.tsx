"use client";

import { Plus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useState } from "react";

import { PodForm } from "@/components/settings/pod-form";
import { Agent } from "@/components/shell/agent";
import { EmptyState } from "@/components/shell/empty-state";
import { Button } from "@/components/ui/button";
import { type Pod, type WorkspaceSettings, workspaceSettingsSchema } from "@/lib/contracts";
import { diffWorkspaceSettings } from "@/lib/diff-workspace-settings";
import { type ReportedPod, sshCommand } from "@/lib/installations/pods";
import { type PodDisplayState, podRows } from "@/lib/settings/pod-rows";
import { isSameSettings } from "@/lib/settings/same-settings";
import { describeWorkspaceIssues, type WorkspaceProblem } from "@/lib/settings/workspace-issues";
import type { CatalogTool } from "@/lib/tool-catalog";

import { saveSettings } from "../settings/actions";

/** How often the list asks the server for fresh pod statuses while a pod is not there yet. */
export const POLL_EVERY_MS = 5000;

const NOTHING_CHANGED =
  "Nothing changed since the last saved version, so there is nothing to save.";
const NO_SETTINGS: WorkspaceSettings = { roles: [], pods: [] };

const STATE_LABEL: Record<PodDisplayState, string> = {
  creating: "Creating",
  starting: "Starting",
  ready: "Ready",
  failed: "Failed",
  stopping: "Stopping",
  stopped: "Stopped",
  deleting: "Deleting",
};

/** The states the agent still has to move away from: while one shows, the list polls for news. */
const PENDING: ReadonlySet<PodDisplayState> = new Set([
  "creating",
  "starting",
  "stopping",
  "deleting",
]);

type Editing = { name: "editing"; pod: Pod; problems: WorkspaceProblem[] };

type Step =
  | { name: "list" }
  | Editing
  | { name: "confirming" | "saving"; settings: WorkspaceSettings; back: Step };

/**
 * The pods of an installation in workspace mode: a list with each pod's status as the agent last
 * reported it, a form to create one, and Stop, Start and Delete. Every change is checked with the
 * contract, then a confirmation lists what it changes, then it is saved as a new version of the
 * whole settings (roles are kept as they are). The page only sends intent: the agent fetches the
 * new version on its next poll and reports what happened, so while a pod is on its way the list
 * refreshes itself. `initial` is the latest version, or null when none was saved yet (`baseVersion`
 * null). The server checks everything again.
 */
export function PodsEditor({
  installationId,
  tools,
  initial,
  reported,
  baseVersion,
}: {
  installationId: string;
  tools: readonly CatalogTool[];
  initial: WorkspaceSettings | null;
  /** The pods as the agent last reported them, or null when it has not yet. */
  reported: ReportedPod[] | null;
  baseVersion: number | null;
}) {
  const id = useId();
  const router = useRouter();
  const [saved, setSaved] = useState<WorkspaceSettings | null>(initial);
  const [base, setBase] = useState<number | null>(baseVersion);
  const [step, setStep] = useState<Step>({ name: "list" });
  const [error, setError] = useState<string | null>(null);
  const [savedVersion, setSavedVersion] = useState<number | null>(null);

  const current = saved ?? NO_SETTINGS;
  const rows = podRows(saved, reported);
  const pending = rows.some((row) => PENDING.has(row.display));

  // While a pod is created, started, stopped or deleted, ask the server for fresh statuses: they
  // arrive as new props (router.refresh keeps the page's state, a form being filled included).
  useEffect(() => {
    if (!pending) return;
    const timer = setInterval(() => router.refresh(), POLL_EVERY_MS);
    return () => clearInterval(timer);
  }, [pending, router]);

  function open() {
    setError(null);
    setSavedVersion(null);
    setStep({
      name: "editing",
      pod: {
        id: "",
        role: current.roles[0].alias,
        owner: "",
        developerKeys: [],
        state: "running",
      },
      problems: [],
    });
  }

  /** Checks `candidate` with the contract and goes to the confirmation, or says what is wrong. */
  function review(candidate: WorkspaceSettings, back: Step, focusedPod?: number) {
    setSavedVersion(null);
    const parsed = workspaceSettingsSchema.safeParse(candidate);
    if (!parsed.success) {
      const problems = describeWorkspaceIssues(
        candidate,
        parsed.error.issues,
        undefined,
        focusedPod,
      );
      if (back.name === "editing") setStep({ ...back, problems });
      else setError(problems[0]?.text ?? "These pods are not valid.");
      return;
    }
    if (saved && isSameSettings(saved, parsed.data)) {
      if (back.name === "editing") setStep({ ...back, problems: [] });
      setError(NOTHING_CHANGED);
      return;
    }
    setError(null);
    setStep({ name: "confirming", settings: parsed.data, back });
  }

  const withPods = (pods: Pod[]): WorkspaceSettings => ({ ...current, pods });

  function reviewPod(editing: Editing) {
    review(withPods([...current.pods, editing.pod]), editing, current.pods.length);
  }

  function setState(podId: string, state: Pod["state"]) {
    review(withPods(current.pods.map((pod) => (pod.id === podId ? { ...pod, state } : pod))), {
      name: "list",
    });
  }

  function remove(podId: string) {
    review(withPods(current.pods.filter((pod) => pod.id !== podId)), { name: "list" });
  }

  async function confirm(settings: WorkspaceSettings, back: Step) {
    setStep({ name: "saving", settings, back });
    const result = await saveSettings(installationId, base, settings);
    if (result.status === "ok") {
      setSaved(settings);
      setBase(result.version);
      setSavedVersion(result.version);
      setError(null);
      setStep({ name: "list" });
    } else {
      setError(result.message);
      setStep(back);
    }
  }

  const errorMessage = error ? (
    <p role="alert" className="text-destructive text-sm">
      {error}
    </p>
  ) : null;

  if (current.roles.length === 0) {
    return (
      <p className="text-muted-foreground max-w-xl text-sm">
        No roles yet. A pod is created from a role, so{" "}
        <Link href={`/installations/${installationId}/roles`} className="underline">
          create a role first
        </Link>
        .
      </p>
    );
  }

  if (step.name === "confirming" || step.name === "saving") {
    const { changes } = diffWorkspaceSettings(saved, step.settings);
    const saving = step.name === "saving";
    return (
      <section aria-labelledby={`${id}-confirm`} className="max-w-2xl space-y-4">
        <h2 id={`${id}-confirm`} className="text-lg font-semibold">
          Confirm your changes
        </h2>
        <ul className="list-disc space-y-1 pl-5 text-sm">
          {changes.length > 0 ? (
            changes.map((change) => <li key={change}>{change}</li>)
          ) : (
            <li>The order of the roles or pods changed.</li>
          )}
        </ul>
        <div className="flex gap-2">
          <Button disabled={saving} onClick={() => confirm(step.settings, step.back)}>
            {saving ? "Saving…" : "Confirm and save"}
          </Button>
          <Button variant="outline" disabled={saving} onClick={() => setStep(step.back)}>
            Cancel
          </Button>
        </div>
      </section>
    );
  }

  if (step.name === "editing") {
    return (
      <section aria-labelledby={`${id}-form`} className="space-y-6">
        <h2 id={`${id}-form`} className="text-lg font-semibold">
          New pod
        </h2>
        <PodForm
          roles={current.roles}
          tools={tools}
          value={step.pod}
          onChange={(pod) => setStep({ ...step, pod })}
          invalid={step.problems.flatMap((problem) =>
            problem.path[0] === "pods" && problem.path[1] === current.pods.length
              ? [problem.path.slice(2)]
              : [],
          )}
        />
        {step.problems.length > 0 ? (
          <div role="alert" className="text-destructive space-y-1 text-sm">
            <p>Fix these first:</p>
            <ul className="list-disc space-y-1 pl-5">
              {step.problems.map((problem, index) => (
                <li key={index}>{problem.text}</li>
              ))}
            </ul>
          </div>
        ) : (
          errorMessage
        )}
        <div className="flex gap-2">
          <Button onClick={() => reviewPod(step)}>Review and save</Button>
          <Button
            variant="outline"
            onClick={() => {
              setError(null);
              setStep({ name: "list" });
            }}
          >
            Cancel
          </Button>
        </div>
      </section>
    );
  }

  const newPod = (
    <Button onClick={() => open()}>
      <Plus aria-hidden="true" />
      New pod
    </Button>
  );

  return (
    <div className="space-y-6">
      {errorMessage}
      {savedVersion !== null ? (
        <p role="status" className="text-sm">
          Saved as version {savedVersion}. The machine applies it on its next poll.
        </p>
      ) : null}

      {rows.length === 0 ? (
        <EmptyState
          icon={<Agent mood="asleep" />}
          title="No pods yet"
          description="A pod is one developer's sealed environment, created from a role. A developer may have several."
          action={newPod}
        />
      ) : (
        <div className="overflow-x-auto rounded-xl border">
          <table className="w-full text-left text-sm">
            <thead className="text-muted-foreground border-b text-xs">
              <tr>
                <th scope="col" className="px-4 py-2.5 font-medium">
                  Pod
                </th>
                <th scope="col" className="px-4 py-2.5 font-medium">
                  Developer
                </th>
                <th scope="col" className="px-4 py-2.5 font-medium">
                  Role
                </th>
                <th scope="col" className="px-4 py-2.5 font-medium">
                  Tools
                </th>
                <th scope="col" className="px-4 py-2.5 font-medium">
                  Status
                </th>
                <th scope="col" className="px-4 py-2.5 font-medium">
                  SSH
                </th>
                <th scope="col" className="px-4 py-2.5 font-medium">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {rows.map((row) => {
                return (
                  <tr key={row.id} id={`pod-${row.id}`}>
                    <th scope="row" className="px-4 py-3 font-medium whitespace-nowrap">
                      {row.id}
                    </th>
                    <td className="px-4 py-3 whitespace-nowrap">{row.owner ?? "—"}</td>
                    <td className="px-4 py-3 whitespace-nowrap">{row.role ?? "—"}</td>
                    <td className="px-4 py-3">
                      {row.tools.length > 0
                        ? row.tools
                            .map((alias) => tools.find((t) => t.alias === alias)?.name ?? alias)
                            .join(", ")
                        : "—"}
                    </td>
                    <td className="px-4 py-3">
                      {STATE_LABEL[row.display]}
                      {row.reason ? (
                        <p className="text-muted-foreground mt-0.5 text-xs">{row.reason}</p>
                      ) : null}
                    </td>
                    <td className="px-4 py-3">
                      {row.ssh ? (
                        <code className="whitespace-nowrap select-all">{sshCommand(row.ssh)}</code>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td className="px-4 py-3 text-right whitespace-nowrap">
                      {row.desired !== null ? (
                        <>
                          {row.desired === "running" ? (
                            <Button
                              variant="outline"
                              size="sm"
                              aria-label={`Stop ${row.id}`}
                              onClick={() => setState(row.id, "stopped")}
                            >
                              Stop
                            </Button>
                          ) : (
                            <Button
                              variant="outline"
                              size="sm"
                              aria-label={`Start ${row.id}`}
                              onClick={() => setState(row.id, "running")}
                            >
                              Start
                            </Button>
                          )}{" "}
                          <Button
                            variant="outline"
                            size="sm"
                            aria-label={`Delete ${row.id}`}
                            onClick={() => remove(row.id)}
                          >
                            Delete
                          </Button>
                        </>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {rows.length > 0 ? newPod : null}
    </div>
  );
}
