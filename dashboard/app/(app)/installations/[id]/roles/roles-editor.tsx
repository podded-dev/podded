"use client";

import { Plus, TriangleAlert } from "lucide-react";
import { useId, useMemo, useState } from "react";

import { RoleForm } from "@/components/settings/role-form";
import { Button } from "@/components/ui/button";
import {
  type BlockedHost,
  type Hardware,
  type Role,
  type WorkspaceSettings,
  workspaceSettingsSchema,
} from "@/lib/contracts";
import { diffWorkspaceSettings } from "@/lib/diff-workspace-settings";
import {
  type BlockedHostDismissal,
  type BlockedHostRequest,
  blockedHostsByRole,
} from "@/lib/installations/blocked-hosts";
import { ROLE_PRESETS, type RolePreset } from "@/lib/settings/role-presets";
import { isSameSettings } from "@/lib/settings/same-settings";
import { formatDateTime } from "@/lib/installations/format";
import { followRoles } from "@/lib/settings/follow-roles";
import { describeRiskyHost, riskyHostsAdded } from "@/lib/settings/risky-hosts";
import { describeWorkspaceIssues, type WorkspaceProblem } from "@/lib/settings/workspace-issues";
import type { CatalogTool } from "@/lib/tool-catalog";

import { saveSettings } from "../settings/actions";
import { dismissBlockedHost, followRenamedRole } from "./actions";
import { BlockedHostsSection } from "./blocked-hosts-section";

const NOTHING_CHANGED =
  "Nothing changed since the last saved version, so there is nothing to save.";
const LAST_ROLE =
  "An installation in workspace mode needs at least one role, so the last one cannot be deleted.";
const NO_SETTINGS: WorkspaceSettings = { roles: [], pods: [] };

type Editing = {
  name: "editing";
  /** The role's place in the list, or null for a new role. */
  index: number | null;
  /** The role's name when the form opened, so its pods and secrets can follow a rename. */
  originalAlias: string | null;
  role: Role;
  problems: WorkspaceProblem[];
};

type Step =
  | { name: "list" }
  | Editing
  | {
      name: "confirming" | "saving";
      settings: WorkspaceSettings;
      back: Step;
      /** What the change did to the application secrets, said before saving (followRoles). */
      notes: string[];
      /** The hosts anyone can write to that the change adds to a role (riskyHostsAdded). */
      warnings: string[];
      /** A role whose name changed: its dismissed blocked hosts follow it once saved. */
      renamed: { from: string; to: string } | null;
    };

const plural = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`;

/**
 * The roles of an installation in workspace mode: a list, a form to create (from a preset) or edit
 * one, and delete. Every change is checked with the contract, then a confirmation lists what it
 * changes, then it is saved as a new version of the whole settings (roles and pods; pods are kept
 * as they are, and follow a renamed role). Application secrets are kept too: they follow a renamed
 * role, and a role deleted, or no longer allowing one of a secret's bound hosts, stops receiving
 * it, which the confirmation explains. `initial` is the latest version, or null when none was
 * saved yet (`baseVersion` null). `hardware` is the machine's last report, for the form to warn
 * about a memory limit the machine cannot give. The server checks everything again.
 *
 * Below the roles, the hosts the egress proxy refused their pods (#315): `blockedHosts` as the machine
 * last reported them (null before it ever did) and the ones dismissed per role, against `applied`, the
 * settings the machine applied (null while none). Allow for this role adds the host to the role and goes
 * to the same confirmation; Dismiss hides it until it is blocked again.
 */
export function RolesEditor({
  installationId,
  tools,
  initial,
  baseVersion,
  hardware,
  blockedHosts,
  dismissals: initialDismissals,
  applied,
}: {
  installationId: string;
  tools: readonly CatalogTool[];
  initial: WorkspaceSettings | null;
  baseVersion: number | null;
  hardware: Hardware | null;
  blockedHosts: BlockedHost[] | null;
  dismissals: BlockedHostDismissal[];
  applied: WorkspaceSettings | null;
}) {
  const id = useId();
  const [saved, setSaved] = useState<WorkspaceSettings | null>(initial);
  const [base, setBase] = useState<number | null>(baseVersion);
  const [step, setStep] = useState<Step>({ name: "list" });
  const [preset, setPreset] = useState<RolePreset["id"]>("blank");
  const [error, setError] = useState<string | null>(null);
  const [savedVersion, setSavedVersion] = useState<number | null>(null);
  const [dismissals, setDismissals] = useState<BlockedHostDismissal[]>(initialDismissals);
  const [dismissing, setDismissing] = useState(false);

  const current = saved ?? NO_SETTINGS;
  const blockedByRole = useMemo(
    () => (blockedHosts ? blockedHostsByRole(current, blockedHosts, dismissals, applied) : null),
    [current, blockedHosts, dismissals, applied],
  );

  function open(index: number | null) {
    const role =
      index === null
        ? structuredClone(ROLE_PRESETS.find((p) => p.id === preset)!.role)
        : current.roles[index];
    setError(null);
    setSavedVersion(null);
    setStep({
      name: "editing",
      index,
      originalAlias: index === null ? null : role.alias,
      role,
      problems: [],
    });
  }

  /**
   * Checks `roles`, with the rest of the settings following them (followRoles), with the contract
   * and goes to the confirmation, or says what is wrong. `renamed` is a role whose name changed.
   */
  function review(
    roles: Role[],
    back: Step,
    focusedRole?: number,
    renamed: { from: string; to: string } | null = null,
    asked: string[] = [],
  ): boolean {
    const followed = followRoles({ ...current, roles }, renamed);
    const candidate = followed.settings;
    const notes = [...asked, ...followed.notes];
    const parsed = workspaceSettingsSchema.safeParse(candidate);
    if (!parsed.success) {
      const problems = describeWorkspaceIssues(candidate, parsed.error.issues, focusedRole);
      if (back.name === "editing") setStep({ ...back, problems });
      else setError(problems[0]?.text ?? "These roles are not valid.");
      return false;
    }
    if (saved && isSameSettings(saved, parsed.data)) {
      if (back.name === "editing") setStep({ ...back, problems: [] });
      setError(NOTHING_CHANGED);
      return false;
    }
    const warnings = riskyHostsAdded(current.roles, parsed.data.roles, renamed).map(
      describeRiskyHost,
    );
    setError(null);
    setStep({ name: "confirming", settings: parsed.data, back, notes, warnings, renamed });
    return true;
  }

  function reviewRole(editing: Editing) {
    const { index, role, originalAlias } = editing;
    const roles =
      index === null
        ? [...current.roles, role]
        : current.roles.map((r, i) => (i === index ? role : r));
    const renamed =
      originalAlias !== null && originalAlias !== role.alias
        ? { from: originalAlias, to: role.alias }
        : null;
    review(roles, editing, index ?? roles.length - 1, renamed);
  }

  function remove(index: number) {
    setSavedVersion(null);
    const role = current.roles[index];
    const pods = current.pods.filter((pod) => pod.role === role.alias).map((pod) => pod.id);
    if (pods.length > 0) {
      setError(
        `The role "${role.alias}" is used by pods (${pods.join(", ")}). Delete them or move them to another role first.`,
      );
      return;
    }
    if (current.roles.length === 1) {
      setError(LAST_ROLE);
      return;
    }
    review(
      current.roles.filter((_, i) => i !== index),
      { name: "list" },
    );
  }

  /** Allow for this role: the role with the host added, through the same confirmation as an edit. */
  function allow(alias: string, request: BlockedHostRequest) {
    setSavedVersion(null);
    const index = current.roles.findIndex((role) => role.alias === alias);
    if (index === -1) return;
    const roles = current.roles.map((role, i) =>
      i === index ? { ...role, egressHosts: [...role.egressHosts, request.host] } : role,
    );
    const times = plural(request.count, "time");
    review(roles, { name: "list" }, index, null, [
      `${request.host} was asked for by ${request.pods.join(", ")} (refused ${times}, last on ${formatDateTime(request.last)}). Allow it only if you know why these pods need it.`,
    ]);
  }

  async function dismiss(role: string, request: BlockedHostRequest) {
    setSavedVersion(null);
    setDismissing(true);
    const result = await dismissBlockedHost(installationId, role, request.host, request.last);
    setDismissing(false);
    if (result.status === "ok") {
      setError(null);
      setDismissals((before) => [...before, { role, host: request.host, through: request.last }]);
    } else {
      setError(result.message);
    }
  }

  /** A renamed role keeps the blocked hosts dismissed for it. If not, they show again: nothing is allowed. */
  async function followRename({ from, to }: { from: string; to: string }) {
    if (!dismissals.some((dismissal) => dismissal.role === from)) return;
    const result = await followRenamedRole(installationId, from, to);
    if (result.status === "ok") {
      setDismissals((before) =>
        before.map((dismissal) =>
          dismissal.role === from ? { ...dismissal, role: to } : dismissal,
        ),
      );
    } else {
      setError(
        `The blocked hosts dismissed for "${from}" show again under "${to}": ${result.message}`,
      );
    }
  }

  async function confirm(confirming: Extract<Step, { name: "confirming" | "saving" }>) {
    const { settings, back, renamed } = confirming;
    setStep({ ...confirming, name: "saving" });
    const result = await saveSettings(installationId, base, settings);
    if (result.status === "ok") {
      setSaved(settings);
      setBase(result.version);
      setSavedVersion(result.version);
      setError(null);
      setStep({ name: "list" });
      if (renamed) await followRename(renamed);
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
        {step.notes.length > 0 ? (
          <ul className="space-y-1 text-sm">
            {step.notes.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        ) : null}
        {step.warnings.length > 0 ? (
          <section
            aria-labelledby={`${id}-risky`}
            className="flex items-start gap-2 rounded-xl border p-3 text-sm"
          >
            <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
            <div className="space-y-1">
              <h3 id={`${id}-risky`} className="font-medium">
                Hosts anyone can write to
              </h3>
              <ul className="space-y-1">
                {step.warnings.map((warning) => (
                  <li key={warning}>{warning}</li>
                ))}
              </ul>
              <p>
                The proxy cannot tell your account there from anyone else&apos;s. You can still
                save.
              </p>
            </div>
          </section>
        ) : null}
        <div className="flex gap-2">
          <Button disabled={saving} onClick={() => confirm(step)}>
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
          {step.index === null ? "New role" : `Edit ${step.originalAlias}`}
        </h2>
        <RoleForm
          tools={tools}
          gatewayModels={current.gateway?.models.map((model) => model.alias)}
          machineMemoryMi={hardware?.ram_mb ?? null}
          value={step.role}
          onChange={(role) => setStep({ ...step, role })}
          errors={step.problems.flatMap((problem) =>
            problem.path[0] === "roles" && problem.path[1] === (step.index ?? current.roles.length)
              ? [{ path: problem.path.slice(2), text: problem.text }]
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
          <Button onClick={() => reviewRole(step)}>Review and save</Button>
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

  return (
    <div className="space-y-6">
      {errorMessage}
      {savedVersion !== null ? (
        <p role="status" className="text-sm">
          Saved as version {savedVersion}.
        </p>
      ) : null}

      {current.roles.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          No roles yet. A role sets the repositories, tools, allowed hosts and folders of the pods
          created from it. Start from a preset or a blank role.
        </p>
      ) : (
        <div className="overflow-x-auto rounded-xl border">
          <table className="w-full text-left text-sm">
            <thead className="text-muted-foreground border-b text-xs">
              <tr>
                <th scope="col" className="px-4 py-2.5 font-medium">
                  Role
                </th>
                <th scope="col" className="px-4 py-2.5 font-medium">
                  Tools
                </th>
                <th scope="col" className="px-4 py-2.5 font-medium">
                  Repositories
                </th>
                <th scope="col" className="px-4 py-2.5 font-medium">
                  Allowed hosts
                </th>
                <th scope="col" className="px-4 py-2.5 font-medium">
                  Pods
                </th>
                <th scope="col" className="px-4 py-2.5 font-medium">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {current.roles.map((role, index) => {
                const pods = current.pods.filter((pod) => pod.role === role.alias).length;
                return (
                  <tr key={role.alias}>
                    <th scope="row" className="px-4 py-3 font-medium whitespace-nowrap">
                      {role.alias}
                    </th>
                    <td className="px-4 py-3">
                      {role.tools.length > 0
                        ? role.tools
                            .map((alias) => tools.find((t) => t.alias === alias)?.name ?? alias)
                            .join(", ")
                        : "None"}
                    </td>
                    <td className="px-4 py-3 tabular-nums">{role.repos.length}</td>
                    <td className="px-4 py-3 tabular-nums">{role.egressHosts.length}</td>
                    <td className="px-4 py-3">{pods > 0 ? plural(pods, "pod") : "None"}</td>
                    <td className="px-4 py-3 text-right whitespace-nowrap">
                      <Button
                        variant="outline"
                        size="sm"
                        aria-label={`Edit ${role.alias}`}
                        onClick={() => open(index)}
                      >
                        Edit
                      </Button>{" "}
                      <Button
                        variant="outline"
                        size="sm"
                        aria-label={`Delete ${role.alias}`}
                        onClick={() => remove(index)}
                      >
                        Delete
                      </Button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <div className="flex flex-wrap items-end gap-2">
        <div className="space-y-1.5">
          <label htmlFor={`${id}-preset`} className="text-sm font-medium">
            Start from
          </label>
          <select
            id={`${id}-preset`}
            value={preset}
            onChange={(event) => setPreset(event.target.value as RolePreset["id"])}
            className="border-input bg-background focus-visible:border-ring focus-visible:ring-ring/50 block h-10 rounded-lg border px-3 text-base outline-none focus-visible:ring-3 sm:text-sm"
          >
            {ROLE_PRESETS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        </div>
        <Button className="h-10" onClick={() => open(null)}>
          <Plus aria-hidden="true" />
          New role
        </Button>
      </div>

      {blockedByRole ? (
        <BlockedHostsSection
          byRole={blockedByRole}
          roles={current.roles.map((role) => role.alias)}
          busy={dismissing}
          onAllow={allow}
          onDismiss={dismiss}
        />
      ) : null}
    </div>
  );
}
