"use client";

import { useId, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  type PreviewRepo,
  type Previews,
  type WorkspaceSettings,
  workspaceSettingsSchema,
} from "@/lib/contracts";
import { diffWorkspaceSettings } from "@/lib/diff-workspace-settings";
import type { PreviewRepoChoice } from "@/lib/settings/preview-repos";
import { isSameSettings } from "@/lib/settings/same-settings";

import { saveSettings } from "../settings/actions";

const INPUT =
  "border-input bg-background focus-visible:border-ring focus-visible:ring-ring/50 aria-invalid:border-destructive h-10 w-full rounded-lg border px-3 text-base transition-colors outline-none focus-visible:ring-3 sm:text-sm";
const NOTHING_CHANGED =
  "Nothing changed since the last saved version, so there is nothing to save.";
/** The form's defaults (spec §5.3). */
const DEFAULTS = { domain: "", maxRunning: "3", ttlDays: "7" };

type Step = { name: "form" } | { name: "confirming" | "saving"; settings: WorkspaceSettings };

/**
 * The previews settings of an installation (spec §8.2): the domain, how many may run, how long they
 * last without a push, and the role each repository's previews run under. Saved as a new version of
 * the whole settings, with the usual confirmation, history and restore.
 *
 * A repository can be picked only when `choices` says so (in a role, deploy key access `ok`, seen by
 * the GitHub App). One already saved that no longer can stays listed, so it can be removed, but is
 * not offered again once removed.
 */
export function PreviewsSettings({
  installationId,
  initial,
  baseVersion,
  choices,
}: {
  installationId: string;
  initial: WorkspaceSettings;
  baseVersion: number | null;
  choices: PreviewRepoChoice[];
}) {
  const id = useId();
  const [saved, setSaved] = useState(initial);
  const [base, setBase] = useState(baseVersion);
  const [domain, setDomain] = useState(initial.previews?.domain ?? DEFAULTS.domain);
  const [maxRunning, setMaxRunning] = useState(
    initial.previews ? String(initial.previews.maxRunning) : DEFAULTS.maxRunning,
  );
  const [ttlDays, setTtlDays] = useState(
    initial.previews ? String(initial.previews.ttlDays) : DEFAULTS.ttlDays,
  );
  const [repos, setRepos] = useState<PreviewRepo[]>(initial.previews?.repos ?? []);
  const [step, setStep] = useState<Step>({ name: "form" });
  const [error, setError] = useState<string | null>(null);
  const [savedVersion, setSavedVersion] = useState<number | null>(null);

  const picked = new Map(repos.map((repo) => [repo.url, repo.role]));
  const savedUrls = new Set(saved.previews?.repos.map((repo) => repo.url) ?? []);

  function toggle(choice: PreviewRepoChoice, on: boolean) {
    setRepos(
      on
        ? [...repos, { url: choice.url, role: choice.roles[0] }]
        : repos.filter((repo) => repo.url !== choice.url),
    );
  }

  function setRole(url: string, role: string) {
    setRepos(repos.map((repo) => (repo.url === url ? { ...repo, role } : repo)));
  }

  function review(candidate: WorkspaceSettings) {
    setSavedVersion(null);
    const parsed = workspaceSettingsSchema.safeParse(candidate);
    if (!parsed.success) {
      const issue =
        parsed.error.issues.find((i) => i.path[0] === "previews") ?? parsed.error.issues[0];
      setError(issue.message);
      return;
    }
    if (isSameSettings(saved, parsed.data)) {
      setError(NOTHING_CHANGED);
      return;
    }
    setError(null);
    setStep({ name: "confirming", settings: parsed.data });
  }

  async function confirm(settings: WorkspaceSettings) {
    setStep({ name: "saving", settings });
    const result = await saveSettings(installationId, base, settings);
    if (result.status === "ok") {
      setSaved(settings);
      setBase(result.version);
      setSavedVersion(result.version);
      setError(null);
      if (!settings.previews) {
        setDomain(DEFAULTS.domain);
        setMaxRunning(DEFAULTS.maxRunning);
        setTtlDays(DEFAULTS.ttlDays);
        setRepos([]);
      }
    } else {
      setError(result.message);
    }
    setStep({ name: "form" });
  }

  if (step.name !== "form") {
    const { changes } = diffWorkspaceSettings(saved, step.settings);
    const busy = step.name === "saving";
    return (
      <section aria-labelledby={`${id}-confirm`} className="max-w-2xl space-y-4">
        <h2 id={`${id}-confirm`} className="text-lg font-semibold">
          Confirm your changes
        </h2>
        <ul className="list-disc space-y-1 pl-5 text-sm">
          {changes.map((change) => (
            <li key={change}>{change}</li>
          ))}
        </ul>
        <div className="flex gap-2">
          <Button disabled={busy} onClick={() => confirm(step.settings)}>
            {busy ? "Saving…" : "Confirm and save"}
          </Button>
          <Button variant="outline" disabled={busy} onClick={() => setStep({ name: "form" })}>
            Cancel
          </Button>
        </div>
      </section>
    );
  }

  // Numbers go to the contract as typed, so "abc" is refused with its message rather than guessed.
  const previews: Previews = {
    domain: domain.trim(),
    maxRunning: maxRunning.trim() === "" ? Number.NaN : Number(maxRunning),
    ttlDays: ttlDays.trim() === "" ? Number.NaN : Number(ttlDays),
    repos,
  };
  const { previews: _kept, ...withoutPreviews } = saved;
  void _kept;
  // Saved repositories no longer in any role (the contract refuses them): listed so they can go.
  const orphans = repos.filter((repo) => !choices.some((choice) => choice.url === repo.url));

  return (
    <div className="max-w-3xl space-y-6">
      {error ? (
        <p role="alert" className="text-destructive text-sm">
          {error}
        </p>
      ) : null}
      {savedVersion !== null ? (
        <p role="status" className="text-sm">
          Saved as version {savedVersion}. The machine applies it on its next poll.
        </p>
      ) : null}

      <div className="grid gap-4 sm:grid-cols-3">
        <div className="space-y-1.5 sm:col-span-3">
          <label htmlFor={`${id}-domain`} className="text-sm font-medium">
            Domain
          </label>
          <input
            id={`${id}-domain`}
            value={domain}
            onChange={(event) => setDomain(event.target.value)}
            autoComplete="off"
            spellCheck={false}
            placeholder="acme-previews.com"
            className={`${INPUT} max-w-md`}
          />
          <p className="text-muted-foreground text-xs">
            A domain of its own on Cloudflare, not a subdomain of your company&apos;s. Each preview
            is one name under it, such as pr-42-api.acme-previews.com.
          </p>
        </div>
        <div className="space-y-1.5">
          <label htmlFor={`${id}-max`} className="text-sm font-medium">
            Previews running at once
          </label>
          <input
            id={`${id}-max`}
            inputMode="numeric"
            value={maxRunning}
            onChange={(event) => setMaxRunning(event.target.value)}
            className={INPUT}
          />
        </div>
        <div className="space-y-1.5">
          <label htmlFor={`${id}-ttl`} className="text-sm font-medium">
            Days without a push before a preview expires
          </label>
          <input
            id={`${id}-ttl`}
            inputMode="numeric"
            value={ttlDays}
            onChange={(event) => setTtlDays(event.target.value)}
            className={INPUT}
          />
        </div>
      </div>

      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">Repositories</legend>
        <p className="text-muted-foreground text-xs">
          Pull requests of a ticked repository get a preview, run under the chosen role&apos;s
          tools, hosts and memory limit. Give previews a role of their own, with gVisor and the
          fewest hosts: they run code nobody has reviewed yet.
        </p>
        {choices.length === 0 && orphans.length === 0 ? (
          <p className="text-muted-foreground text-sm">No role has a repository yet.</p>
        ) : (
          <ul className="divide-y rounded-xl border">
            {choices.map((choice) => {
              const on = picked.has(choice.url);
              // A saved one that can no longer be picked may still be unticked, never ticked again.
              const disabled = choice.blocked !== null && !(on && savedUrls.has(choice.url));
              return (
                <li key={choice.url} className="flex flex-wrap items-center gap-3 px-3 py-2">
                  <label className="flex min-w-0 flex-1 items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={on}
                      disabled={disabled}
                      onChange={(event) => toggle(choice, event.target.checked)}
                    />
                    <span className="font-mono text-xs break-all">{choice.url}</span>
                  </label>
                  {on && choice.roles.length > 1 ? (
                    <select
                      aria-label={`Role for ${choice.url}`}
                      value={picked.get(choice.url)}
                      onChange={(event) => setRole(choice.url, event.target.value)}
                      className="border-input bg-background h-8 rounded-lg border px-2 text-sm"
                    >
                      {choice.roles.map((role) => (
                        <option key={role} value={role}>
                          {role}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <span className="text-muted-foreground text-xs">
                      {on ? picked.get(choice.url) : choice.roles.join(", ")}
                    </span>
                  )}
                  {choice.blocked ? (
                    <p className="text-muted-foreground w-full text-xs">{choice.blocked}</p>
                  ) : null}
                </li>
              );
            })}
            {orphans.map((repo) => (
              <li key={repo.url} className="flex flex-wrap items-center gap-3 px-3 py-2">
                <label className="flex min-w-0 flex-1 items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked
                    onChange={() => setRepos(repos.filter((r) => r.url !== repo.url))}
                  />
                  <span className="font-mono text-xs break-all">{repo.url}</span>
                </label>
                <p className="text-muted-foreground w-full text-xs">
                  No role has this repository any more: untick it to save.
                </p>
              </li>
            ))}
          </ul>
        )}
      </fieldset>

      <div className="flex gap-2">
        <Button onClick={() => review({ ...saved, previews })}>Review and save</Button>
        {saved.previews ? (
          <Button variant="outline" onClick={() => review(withoutPreviews)}>
            Turn previews off
          </Button>
        ) : null}
      </div>
    </div>
  );
}
