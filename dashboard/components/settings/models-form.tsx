"use client";

import { CircleCheck, CircleHelp, CircleX, TriangleAlert } from "lucide-react";
import { useId, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { type CatalogModel, type Fit, fitFor, formatGb, USE_LABELS } from "@/lib/catalog";
import { aliasSchema, type Hardware, ollamaNameSchema, type Settings } from "@/lib/contracts";

type Models = Settings["models"];

/**
 * The models of an installation: the chat models in use (add and remove, at least one) and the
 * embedding model (fixed, shown read-only). Controlled: it shows `value`, and calls `onChange`
 * with the whole new `models` object. It fetches nothing.
 *
 * A model added from the catalog is saved under the catalog's own alias and Ollama name, so the
 * aliases stay unique and valid (Contract 1) without this form having to check them.
 *
 * Each model shows whether it fits the machine (from `hardware`). A model that does not fit is not
 * blocked: adding it needs a confirmation that states why. A model of the user's own (an Ollama name
 * typed under "Advanced") is not in the library, so nothing is known about its fit or its licence.
 *
 * `onChange` carries only the models. Groups name models by alias, so the page that holds the
 * settings must drop a removed model from every group before it validates or saves.
 */
export function ModelsForm({
  catalog,
  hardware,
  value,
  onChange,
}: {
  catalog: readonly CatalogModel[];
  /** What the machine last reported, or null when it has not reported yet ("unknown"). */
  hardware: Hardware | null;
  value: Models;
  onChange: (models: Models) => void;
}) {
  const idPrefix = useId();
  const inUseHeading = useRef<HTMLHeadingElement>(null);

  const inUseAliases = new Set(value.chat.map((m) => m.alias));
  const inUseOllama = new Set(value.chat.map((m) => m.ollama));
  const available = catalog.filter(
    (m) => m.kind === "chat" && !inUseAliases.has(m.alias) && !inUseOllama.has(m.ollamaName),
  );
  const embeddingModel = catalog.find(
    (m) => m.kind === "embedding" && m.ollamaName === value.embedding.ollama,
  );
  const [search, setSearch] = useState("");
  const [useFilter, setUseFilter] = useState("");
  const query = search.trim().toLowerCase();
  const shown = available.filter(
    (m) =>
      (useFilter === "" || m.useLabel === useFilter) &&
      (query === "" ||
        [m.displayName, m.ollamaName, m.useLabel, m.goodFor, m.languages].some((text) =>
          text.toLowerCase().includes(query),
        )),
  );
  const isOnlyChatModel = value.chat.length === 1;
  const keepOneId = `${idPrefix}-keep-one`;

  function changeChat(chat: Models["chat"]) {
    onChange({ chat, embedding: value.embedding });
    // The button that was clicked is about to disappear (or go disabled): put focus on something
    // that stays, so a keyboard or screen reader user does not end up at the top of the page.
    inUseHeading.current?.focus();
  }

  return (
    <div className="space-y-8">
      <section aria-labelledby={`${idPrefix}-in-use`} className="space-y-3">
        <h3
          id={`${idPrefix}-in-use`}
          ref={inUseHeading}
          tabIndex={-1}
          className="text-base font-semibold outline-none"
        >
          Chat models in use
        </h3>
        {value.chat.length > 0 ? (
          <ul aria-label="Chat models in use" className="divide-y rounded-xl border">
            {value.chat.map((chosen) => {
              const model = catalog.find(
                (m) => m.kind === "chat" && m.ollamaName === chosen.ollama,
              );
              const name = model?.displayName ?? chosen.alias;
              return (
                <li key={chosen.alias} aria-label={name} className="flex items-start gap-3 p-4">
                  <div className="min-w-0 flex-1">
                    <p className="font-medium">{name}</p>
                    {model ? (
                      <ModelDetails model={model} />
                    ) : (
                      <p className="text-muted-foreground mt-1 text-sm">
                        Not in the catalog any more ({chosen.ollama}).
                      </p>
                    )}
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    aria-label={`Remove ${name}`}
                    aria-describedby={isOnlyChatModel ? keepOneId : undefined}
                    disabled={isOnlyChatModel}
                    onClick={() => changeChat(value.chat.filter((m) => m.alias !== chosen.alias))}
                  >
                    Remove
                  </Button>
                </li>
              );
            })}
          </ul>
        ) : null}
        {value.chat.length === 0 ? (
          <p className="text-muted-foreground text-sm">Add at least one chat model below.</p>
        ) : null}
        {isOnlyChatModel ? (
          <p id={keepOneId} className="text-muted-foreground text-sm">
            Keep at least one chat model: add another before removing this one.
          </p>
        ) : null}
      </section>

      <section aria-labelledby={`${idPrefix}-add`} className="space-y-3">
        <h3 id={`${idPrefix}-add`} className="text-base font-semibold">
          Add a model
        </h3>
        <HardwareSummary hardware={hardware} />
        {available.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            Every model in the catalog is already in use.
          </p>
        ) : (
          <>
            <div className="flex flex-col gap-3 sm:flex-row">
              <div className="flex-1 space-y-1">
                <label htmlFor={`${idPrefix}-search`} className="text-sm font-medium">
                  Search models
                </label>
                <input
                  id={`${idPrefix}-search`}
                  type="search"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  autoComplete="off"
                  spellCheck={false}
                  className={INPUT_CLASS}
                />
              </div>
              <div className="space-y-1 sm:w-48">
                <label htmlFor={`${idPrefix}-use`} className="text-sm font-medium">
                  Use
                </label>
                <select
                  id={`${idPrefix}-use`}
                  value={useFilter}
                  onChange={(event) => setUseFilter(event.target.value)}
                  className={INPUT_CLASS}
                >
                  <option value="">All</option>
                  {USE_LABELS.filter((label) => available.some((m) => m.useLabel === label)).map(
                    (label) => (
                      <option key={label} value={label}>
                        {label}
                      </option>
                    ),
                  )}
                </select>
              </div>
            </div>
            {shown.length === 0 ? (
              <p role="status" className="text-muted-foreground text-sm">
                No model matches your search.
              </p>
            ) : (
              <ul aria-label="Models you can add" className="divide-y rounded-xl border">
                {shown.map((model) => (
                  <AvailableModelRow
                    key={model.alias}
                    model={model}
                    fit={fitFor(model, hardware)}
                    onAdd={() =>
                      changeChat([...value.chat, { alias: model.alias, ollama: model.ollamaName }])
                    }
                  />
                ))}
              </ul>
            )}
          </>
        )}
        <CustomModel
          taken={{ aliases: [...inUseAliases, value.embedding.alias], ollama: inUseOllama }}
          onAdd={(model) => changeChat([...value.chat, model])}
        />
      </section>

      <section aria-labelledby={`${idPrefix}-embedding`} className="space-y-2">
        <h3 id={`${idPrefix}-embedding`} className="text-base font-semibold">
          Embedding model
        </h3>
        <div className="rounded-xl border border-dashed p-4">
          <p className="font-medium">{embeddingModel?.displayName ?? value.embedding.alias}</p>
          <p className="text-muted-foreground mt-1 text-sm">
            The embedding model is fixed for now: changing it would mean re-indexing every document,
            so it cannot be changed here.
          </p>
        </div>
      </section>
    </div>
  );
}

/**
 * A model that can be added. A license nobody has told us allows commercial use, and a model that
 * does not fit the machine, must each be confirmed first: the confirmations live here, with the row,
 * so they start unchecked every time the model is offered again and are never part of the settings.
 */
function AvailableModelRow({
  model,
  fit,
  onAdd,
}: {
  model: CatalogModel;
  fit: Fit;
  onAdd: () => void;
}) {
  const needsLicenseCheck = model.commercialUse !== "yes";
  const needsFitCheck = fit.badge === "too-big";
  const [licenseChecked, setLicenseChecked] = useState(false);
  const [fitChecked, setFitChecked] = useState(false);
  const blocked = (needsLicenseCheck && !licenseChecked) || (needsFitCheck && !fitChecked);

  return (
    <li
      aria-label={model.displayName}
      className="flex flex-col gap-3 p-4 sm:flex-row sm:items-start"
    >
      <div className="min-w-0 flex-1 space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <p className="font-medium">{model.displayName}</p>
          <FitBadge fit={fit} />
        </div>
        <ModelDetails model={model} />
        {fit.reason ? (
          <p className="text-sm">
            {fit.reason}
            {needsFitCheck ? " It may fail or run out of memory." : null}
          </p>
        ) : null}
        {needsFitCheck ? (
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={fitChecked}
              onChange={(event) => setFitChecked(event.target.checked)}
            />
            <span>
              I understand it does not fit this machine
              <span className="sr-only"> ({model.displayName})</span>
            </span>
          </label>
        ) : null}
        {needsLicenseCheck ? (
          <>
            <LicenseWarning model={model} />
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={licenseChecked}
                onChange={(event) => setLicenseChecked(event.target.checked)}
              />
              <span>
                I have checked the license
                <span className="sr-only"> of {model.displayName}</span>
              </span>
            </label>
          </>
        ) : null}
      </div>
      <Button
        type="button"
        size="sm"
        aria-label={`Add ${model.displayName}`}
        disabled={blocked}
        onClick={() => {
          // The button is disabled too: this is the check that does not depend on it.
          if (!blocked) onAdd();
        }}
      >
        Add
      </Button>
    </li>
  );
}

const INPUT_CLASS =
  "border-input bg-background focus-visible:border-ring focus-visible:ring-ring/50 aria-invalid:border-destructive h-10 w-full rounded-lg border px-3 text-base transition-colors outline-none focus-visible:ring-3 sm:text-sm";

const BADGES = {
  fits: {
    label: "Fits this machine",
    Icon: CircleCheck,
    className: "bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200",
  },
  tight: {
    label: "Tight",
    Icon: TriangleAlert,
    className: "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200",
  },
  "too-big": {
    label: "Too big for this machine",
    Icon: CircleX,
    className: "bg-red-100 text-red-900 dark:bg-red-950 dark:text-red-200",
  },
  unknown: {
    label: "Fit unknown",
    Icon: CircleHelp,
    className: "bg-muted text-muted-foreground",
  },
} as const;

/** Text and an icon, never colour alone. */
function FitBadge({ fit }: { fit: Fit }) {
  const { label, Icon, className } = BADGES[fit.badge];
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ${className}`}
    >
      <Icon aria-hidden="true" className="size-3.5" />
      {label}
    </span>
  );
}

function HardwareSummary({ hardware }: { hardware: Hardware | null }) {
  return (
    <div className="text-muted-foreground space-y-1 text-sm">
      <p>
        {hardware === null
          ? "This machine has not reported its hardware yet, so we cannot say which models fit."
          : `This machine: ${formatGb(hardware.ram_mb)} RAM, ${formatGb(hardware.disk_free_mb)} free disk, ${hardware.cpu_cores} CPU ${hardware.cpu_cores === 1 ? "core" : "cores"}, ${hardware.gpu_count === 0 ? "no GPU" : `${hardware.gpu_count} GPU${hardware.gpu_count === 1 ? "" : "s"} (not used yet)`}.`}
      </p>
      <p>Models run on the CPU: the installer cannot use a GPU yet.</p>
    </div>
  );
}

/**
 * Any Ollama model, typed by name. Marked advanced: it is not in the library, so we know nothing
 * about its size, its fit or its licence. The rules are Contract 1's own.
 */
function CustomModel({
  taken,
  onAdd,
}: {
  taken: { aliases: string[]; ollama: Set<string> };
  onAdd: (model: { alias: string; ollama: string }) => void;
}) {
  const id = useId();
  const [alias, setAlias] = useState("");
  const [ollama, setOllama] = useState("");
  const [error, setError] = useState<string | null>(null);

  function add() {
    const checkedAlias = aliasSchema.safeParse(alias.trim());
    const checkedOllama = ollamaNameSchema.safeParse(ollama.trim());
    const problem = !checkedAlias.success
      ? checkedAlias.error.issues[0].message
      : !checkedOllama.success
        ? checkedOllama.error.issues[0].message
        : taken.aliases.includes(checkedAlias.data)
          ? `The alias "${checkedAlias.data}" is already used.`
          : taken.ollama.has(checkedOllama.data)
            ? `The model "${checkedOllama.data}" is already in use.`
            : null;
    if (problem || !checkedAlias.success || !checkedOllama.success) {
      setError(problem);
      return;
    }
    setError(null);
    setAlias("");
    setOllama("");
    onAdd({ alias: checkedAlias.data, ollama: checkedOllama.data });
  }

  return (
    <details className="rounded-xl border p-4">
      <summary className="cursor-pointer text-sm font-medium">
        Advanced: use any Ollama model
      </summary>
      <div className="mt-3 space-y-3">
        <p className="text-muted-foreground text-sm">
          A model of your own is not in the library: we cannot say whether it fits this machine or
          what its license allows. Check both before you add it.
        </p>
        <div className="flex flex-col gap-3 sm:flex-row">
          <div className="flex-1 space-y-1">
            <label htmlFor={`${id}-alias`} className="text-sm font-medium">
              Alias
            </label>
            <input
              id={`${id}-alias`}
              value={alias}
              onChange={(event) => setAlias(event.target.value)}
              autoComplete="off"
              spellCheck={false}
              className={INPUT_CLASS}
            />
          </div>
          <div className="flex-1 space-y-1">
            <label htmlFor={`${id}-ollama`} className="text-sm font-medium">
              Ollama model name
            </label>
            <input
              id={`${id}-ollama`}
              value={ollama}
              onChange={(event) => setOllama(event.target.value)}
              placeholder="qwen2.5:1.5b"
              autoComplete="off"
              spellCheck={false}
              className={INPUT_CLASS}
            />
          </div>
        </div>
        {error ? (
          <p role="alert" className="text-destructive text-sm">
            {error}
          </p>
        ) : null}
        <Button type="button" variant="outline" size="sm" onClick={add}>
          Add my own model
        </Button>
      </div>
    </details>
  );
}

function ModelDetails({ model }: { model: CatalogModel }) {
  return (
    <div className="text-muted-foreground space-y-0.5 text-sm">
      <p>
        <span className="bg-muted text-foreground mr-2 rounded-full px-2 py-0.5 text-xs font-medium">
          {model.useLabel}
        </span>
        {model.goodFor}
      </p>
      <p>Languages: {model.languages}.</p>
      <p>
        {model.sizeGb === null ? "Download size unknown" : `${model.sizeGb} GB download`}
        {" · "}
        {model.minRamGb === null
          ? "Minimum RAM unknown"
          : `needs about ${model.minRamGb} GB RAM (estimate)`}
        {" · "}
        {model.speedHint}
      </p>
      <p>
        {model.license === null ? (
          "No license on record"
        ) : model.licenseUrl ? (
          <>
            License:{" "}
            <a href={model.licenseUrl} target="_blank" rel="noreferrer" className="underline">
              {model.license}
            </a>
          </>
        ) : (
          `License: ${model.license}`
        )}
        {model.licenseCheckedOn ? ` (checked ${model.licenseCheckedOn})` : null}
        {" · "}
        Commercial use: {model.commercialUse}
        {model.licenseVerified ? null : " · not checked by a person yet"}
      </p>
    </div>
  );
}

function LicenseWarning({ model }: { model: CatalogModel }) {
  const text =
    model.commercialUse === "restricted"
      ? "Commercial use of this model is restricted by its license. Read the license before you use the model for work."
      : "We could not confirm whether the license of this model allows commercial use. Read it before you use the model for work.";
  return (
    <div role="note" className="flex gap-2 rounded-lg border border-dashed p-3 text-sm">
      <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
      <p>{text}</p>
    </div>
  );
}
