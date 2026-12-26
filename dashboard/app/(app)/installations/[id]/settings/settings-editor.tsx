"use client";

import { TriangleAlert } from "lucide-react";
import { useState } from "react";

import { GroupsForm } from "@/components/settings/groups-form";
import { ModelsForm } from "@/components/settings/models-form";
import { Button } from "@/components/ui/button";
import type { CatalogModel } from "@/lib/catalog";
import { type Hardware, type Settings, settingsSchema } from "@/lib/contracts";
import { diffSettings } from "@/lib/diff-settings";
import { isSameSettings } from "@/lib/settings/same-settings";
import { dropUnknownModels } from "@/lib/settings/groups";

import { saveSettings } from "./actions";

const NOTHING_CHANGED =
  "Nothing changed since the last saved version, so there is nothing to save.";

type Step =
  | { name: "editing" }
  | { name: "confirming"; settings: Settings }
  | { name: "saving"; settings: Settings };

/**
 * The settings of one installation: the models form and the groups form, then a confirmation step
 * that lists what changes (and warns about model downloads) before anything is saved. `initial` is
 * the latest saved version, or the defaults for a new installation (`baseVersion` null, where
 * saving as is makes version 1). The server checks everything again: this only saves a round trip.
 */
export function SettingsEditor({
  installationId,
  catalog,
  hardware,
  initial,
  baseVersion,
}: {
  installationId: string;
  catalog: readonly CatalogModel[];
  /** What the machine last reported, or null when it has not reported yet. */
  hardware: Hardware | null;
  initial: Settings;
  /** The version `initial` was loaded from, or null when none was saved yet. */
  baseVersion: number | null;
}) {
  const [saved, setSaved] = useState<Settings | null>(baseVersion === null ? null : initial);
  const [base, setBase] = useState<number | null>(baseVersion);
  const [draft, setDraft] = useState<Settings>(initial);
  const [step, setStep] = useState<Step>({ name: "editing" });
  const [error, setError] = useState<string | null>(null);
  const [savedVersion, setSavedVersion] = useState<number | null>(null);

  const modelAliases = [...draft.models.chat.map((m) => m.alias), draft.models.embedding.alias];

  function review() {
    setSavedVersion(null);
    // A removed model leaves every group before the contract looks at them.
    const candidate = { ...draft, groups: dropUnknownModels(draft.groups, modelAliases) };
    const parsed = settingsSchema.safeParse(candidate);
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "These settings are not valid.");
      return;
    }
    if (saved && isSameSettings(saved, parsed.data)) {
      setError(NOTHING_CHANGED);
      return;
    }
    setError(null);
    setStep({ name: "confirming", settings: parsed.data });
  }

  async function confirm(settings: Settings) {
    setStep({ name: "saving", settings });
    const result = await saveSettings(installationId, base, settings);
    if (result.status === "ok") {
      setSaved(settings);
      setDraft(settings);
      setBase(result.version);
      setSavedVersion(result.version);
      setError(null);
    } else {
      setError(result.message);
    }
    setStep({ name: "editing" });
  }

  if (step.name !== "editing") {
    const { changes, requiresDownload } = diffSettings(saved, step.settings);
    const saving = step.name === "saving";
    return (
      <section aria-labelledby="confirm-heading" className="max-w-2xl space-y-4">
        <h2 id="confirm-heading" className="text-lg font-semibold">
          Confirm your changes
        </h2>
        <ul className="list-disc space-y-1 pl-5 text-sm">
          {changes.length > 0 ? (
            changes.map((change) => <li key={change}>{change}</li>)
          ) : (
            <li>The order of the models or groups changed.</li>
          )}
        </ul>
        {requiresDownload.length > 0 ? (
          <p className="flex items-start gap-2 rounded-xl border p-3 text-sm">
            <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
            <span>
              This downloads a new model on the machine ({requiresDownload.join(", ")}). It can take
              a while and uses disk space and bandwidth.
            </span>
          </p>
        ) : null}
        <div className="flex gap-2">
          <Button disabled={saving} onClick={() => confirm(step.settings)}>
            {saving ? "Saving…" : "Confirm and save"}
          </Button>
          <Button variant="outline" disabled={saving} onClick={() => setStep({ name: "editing" })}>
            Cancel
          </Button>
        </div>
      </section>
    );
  }

  return (
    <div className="space-y-10">
      <section aria-labelledby="models-heading" className="space-y-4">
        <h2 id="models-heading" className="text-lg font-semibold">
          Models
        </h2>
        <ModelsForm
          catalog={catalog}
          hardware={hardware}
          value={draft.models}
          onChange={(models) => setDraft((current) => ({ ...current, models }))}
        />
      </section>
      <section aria-labelledby="groups-heading" className="space-y-4">
        <h2 id="groups-heading" className="text-lg font-semibold">
          Groups
        </h2>
        <GroupsForm
          models={modelAliases}
          value={draft.groups}
          onChange={(groups) => setDraft((current) => ({ ...current, groups }))}
        />
      </section>
      {error ? (
        <p role="alert" className="text-destructive text-sm">
          {error}
        </p>
      ) : null}
      {savedVersion !== null ? (
        <p role="status" className="text-sm">
          Saved as version {savedVersion}. The agent picks it up within a minute.
        </p>
      ) : null}
      <Button onClick={review}>Review changes</Button>
    </div>
  );
}
