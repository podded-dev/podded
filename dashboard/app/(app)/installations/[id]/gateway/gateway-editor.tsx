"use client";

import { Plus, Trash2 } from "lucide-react";
import Link from "next/link";
import { useId, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  type Gateway,
  MAX_GATEWAY_MODELS,
  type WorkspaceSettings,
  workspaceSettingsSchema,
} from "@/lib/contracts";
import { diffWorkspaceSettings } from "@/lib/diff-workspace-settings";
import { destinationOf, type ProviderKeyStatus } from "@/lib/installations/provider-key";
import { isSameSettings } from "@/lib/settings/same-settings";

import { ProviderKeyStatusText } from "../keys/provider-key-status";
import { saveSettings } from "../settings/actions";

const INPUT =
  "border-input bg-background focus-visible:border-ring focus-visible:ring-ring/50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 h-10 w-full rounded-lg border px-3 text-base transition-colors outline-none focus-visible:ring-3 aria-invalid:ring-3 sm:text-sm";
const NOTHING_CHANGED =
  "Nothing changed since the last saved version, so there is nothing to save.";
const EMPTY: Gateway = { baseUrl: "", models: [{ alias: "", model: "" }] };

type Step = { name: "form" } | { name: "confirming" | "saving"; settings: WorkspaceSettings };

/**
 * The model gateway of an installation in workspace mode (#186, ADR 11): where the open model is
 * served and which models the pods may ask for. Both are settings: checked with the contract,
 * confirmed, and saved as a new version of the whole settings.
 *
 * The client's key for the provider is not a setting, and is not entered here: it is sealed in the
 * browser to the machine key on the Keys & access page (#287, ADR 16). This page only shows its
 * status, and after a save that leaves the gateway without a key it can use, says where to enter it.
 */
export function GatewayEditor({
  installationId,
  initial,
  baseVersion,
  keyStatus,
}: {
  installationId: string;
  initial: WorkspaceSettings | null;
  baseVersion: number | null;
  keyStatus: ProviderKeyStatus;
}) {
  const id = useId();
  const [saved, setSaved] = useState(initial);
  const [base, setBase] = useState(baseVersion);
  const [gateway, setGateway] = useState<Gateway>(initial?.gateway ?? EMPTY);
  const [step, setStep] = useState<Step>({ name: "form" });
  const [error, setError] = useState<string | null>(null);
  const [savedVersion, setSavedVersion] = useState<number | null>(null);
  // After a save, the key the gateway still needs: entered on Keys & access, or set on the machine.
  const [needsKey, setNeedsKey] = useState<"entered" | "on-machine" | null>(null);

  if (!saved || saved.roles.length === 0) {
    return (
      <p className="text-muted-foreground max-w-xl text-sm">
        A gateway belongs to an installation&apos;s pods, so{" "}
        <Link href={`/installations/${installationId}/roles`} className="underline">
          create a role first
        </Link>
        .
      </p>
    );
  }

  function review(candidate: WorkspaceSettings) {
    setSavedVersion(null);
    const parsed = workspaceSettingsSchema.safeParse(candidate);
    if (!parsed.success) {
      const issue =
        parsed.error.issues.find((i) => i.path[0] === "gateway") ?? parsed.error.issues[0];
      setError(issue.message);
      return;
    }
    if (saved && isSameSettings(saved, parsed.data)) {
      setError(NOTHING_CHANGED);
      return;
    }
    setError(null);
    setStep({ name: "confirming", settings: parsed.data });
  }

  /**
   * The key a gateway sending to `host` still needs, or null when it has one it can use. A key set on
   * the machine (#289) is changed there; one saved here is entered on Keys & access. Either is used
   * only for the host it was given for, which the machine never sends elsewhere.
   */
  function keyNeeded(host: string): "entered" | "on-machine" | null {
    if (keyStatus.status === "set-on-machine") {
      return keyStatus.destinationChanged || keyStatus.gatewayHost !== host ? "on-machine" : null;
    }
    return keyStatus.status === "saved" && keyStatus.destination === host ? null : "entered";
  }

  async function confirm(settings: WorkspaceSettings) {
    setStep({ name: "saving", settings });
    const result = await saveSettings(installationId, base, settings);
    if (result.status === "ok") {
      setSaved(settings);
      setBase(result.version);
      setSavedVersion(result.version);
      setNeedsKey(settings.gateway ? keyNeeded(destinationOf(settings.gateway.baseUrl)) : null);
      setError(null);
      if (!settings.gateway) setGateway(EMPTY);
      setStep({ name: "form" });
    } else {
      setError(result.message);
      setStep({ name: "form" });
    }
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

  const setModel = (index: number, patch: Partial<Gateway["models"][number]>) =>
    setGateway({
      ...gateway,
      models: gateway.models.map((model, i) => (i === index ? { ...model, ...patch } : model)),
    });
  const keysPage = `/installations/${installationId}/keys`;
  const { gateway: _kept, ...withoutGateway } = saved;
  void _kept;

  return (
    <div className="max-w-2xl space-y-10">
      <section aria-labelledby={`${id}-provider`} className="space-y-6">
        <div className="space-y-1">
          <h2 id={`${id}-provider`} className="text-lg font-semibold">
            Open model
          </h2>
          <p className="text-muted-foreground text-sm">
            Codex in your pods uses an open model served by a provider you pay directly (Together,
            Fireworks, or any OpenAI-compatible service). Pods reach the gateway on this machine,
            never the provider. Claude Code is not affected.
          </p>
        </div>

        {error ? (
          <p role="alert" className="text-destructive text-sm">
            {error}
          </p>
        ) : null}
        {savedVersion !== null ? (
          <p role="status" className="text-sm">
            Saved as version {savedVersion}. The machine applies it on its next poll.
            {needsKey === "entered" ? (
              <>
                {" "}
                Next, enter the provider key on{" "}
                <Link href={keysPage} className="underline">
                  Keys &amp; access
                </Link>
                : the gateway cannot reach the provider without it.
              </>
            ) : needsKey === "on-machine" ? (
              <>
                {" "}
                Next, set the provider key again on the machine, for this address: it was set there
                for another one, which the machine never sends it to. See{" "}
                <Link href={keysPage} className="underline">
                  Keys &amp; access
                </Link>{" "}
                for how.
              </>
            ) : null}
          </p>
        ) : null}

        <div className="max-w-md space-y-1.5">
          <label htmlFor={`${id}-url`} className="text-sm font-medium">
            Provider address
          </label>
          <input
            id={`${id}-url`}
            value={gateway.baseUrl}
            onChange={(event) => setGateway({ ...gateway, baseUrl: event.target.value })}
            autoComplete="off"
            spellCheck={false}
            placeholder="https://api.together.xyz/v1"
            className={INPUT}
          />
        </div>

        <div className="space-y-3">
          <p className="text-sm font-medium">Models</p>
          <p className="text-muted-foreground text-xs">
            The first one is what Codex uses. The name is what your pods see; the provider&apos;s
            name is what the provider calls it.
          </p>
          {gateway.models.map((model, index) => (
            <div key={index} className="flex flex-wrap items-end gap-3">
              <div className="w-44 space-y-1.5">
                <label htmlFor={`${id}-alias-${index}`} className="text-xs font-medium">
                  Model name
                </label>
                <input
                  id={`${id}-alias-${index}`}
                  value={model.alias}
                  onChange={(event) => setModel(index, { alias: event.target.value })}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="qwen3-coder"
                  className={INPUT}
                />
              </div>
              <div className="min-w-60 flex-1 space-y-1.5">
                <label htmlFor={`${id}-model-${index}`} className="text-xs font-medium">
                  Provider&apos;s name for it
                </label>
                <input
                  id={`${id}-model-${index}`}
                  value={model.model}
                  onChange={(event) => setModel(index, { model: event.target.value })}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="Qwen/Qwen3-Coder-480B-A35B-Instruct"
                  className={INPUT}
                />
              </div>
              {gateway.models.length > 1 ? (
                <Button
                  variant="outline"
                  aria-label={`Remove model ${model.alias || index + 1}`}
                  onClick={() =>
                    setGateway({ ...gateway, models: gateway.models.filter((_, i) => i !== index) })
                  }
                >
                  <Trash2 aria-hidden="true" />
                </Button>
              ) : null}
            </div>
          ))}
          {gateway.models.length < MAX_GATEWAY_MODELS ? (
            <Button
              variant="outline"
              onClick={() =>
                setGateway({ ...gateway, models: [...gateway.models, { alias: "", model: "" }] })
              }
            >
              <Plus aria-hidden="true" /> Add a model
            </Button>
          ) : null}
        </div>

        <div className="flex gap-2">
          <Button onClick={() => review({ ...saved, gateway })}>Review and save</Button>
          {saved.gateway ? (
            <Button variant="outline" onClick={() => review(withoutGateway)}>
              Remove the gateway
            </Button>
          ) : null}
        </div>
      </section>

      {saved.gateway ? (
        <section aria-labelledby={`${id}-key`} className="space-y-2">
          <h2 id={`${id}-key`} className="text-lg font-semibold">
            Provider key
          </h2>
          <p className="text-sm">
            <ProviderKeyStatusText installationId={installationId} status={keyStatus} />
          </p>
          <p className="text-muted-foreground text-sm">
            Your key for the provider is sealed in your browser so that only this machine can open
            it. Enter, replace or remove it on{" "}
            <Link href={keysPage} className="underline">
              Keys &amp; access
            </Link>
            .
          </p>
        </section>
      ) : null}
    </div>
  );
}
