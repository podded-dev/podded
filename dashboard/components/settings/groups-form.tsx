"use client";

import { Plus } from "lucide-react";
import { useEffect, useId, useRef } from "react";

import { Button } from "@/components/ui/button";
import { type Group, type GroupIssue, validateGroups } from "@/lib/contracts";
import { dropUnknownModels } from "@/lib/settings/groups";

/**
 * The groups of an installation: who may use which models. Each group has an alias (renamed in
 * place) and the models it may use (checkboxes). Controlled: it shows `value`, and calls `onChange`
 * with the whole new list of groups. It fetches nothing.
 *
 * `models` are the aliases a group may name: the chat models and the embedding model, so it is never
 * empty. Every rule of Contract 1 about groups is shown inline, next to the field it is about, and
 * comes from the same function the schema uses (validateGroups), so the two cannot disagree.
 *
 * When a model disappears from `models` (the person removed it upstream), it is taken out of every
 * group that had it: the form calls `onChange` with the cleaned groups, and never shows the model in
 * the meantime. Groups stay, even when they are left with no models (the form then says the group needs one, and the contract refuses the save).
 */
export function GroupsForm({
  models,
  value,
  onChange,
}: {
  models: readonly string[];
  value: readonly Group[];
  onChange: (groups: Group[]) => void;
}) {
  const idPrefix = useId();
  // Groups have no id of their own, so the rows are keyed by position: removing a group in the
  // middle shifts the ones after it, which is harmless because every field is controlled.
  const aliasInputs = useRef<(HTMLInputElement | null)[]>([]);
  const addButton = useRef<HTMLButtonElement>(null);
  // The number of groups to wait for before putting the cursor in the last one's name.
  const focusLastWhenCount = useRef<number | null>(null);

  const knownModels = [...new Set(models)];
  const groups = dropUnknownModels(value, knownModels);
  const issues = validateGroups(groups, knownModels);
  const noGroupsIssue = issues.find((issue) => issue.path.length === 0);
  const hasRemovedModel = groups.some((group, i) => group.models.length !== value[i].models.length);

  useEffect(() => {
    // Runs after every render, and does something only while a removed model is still in the groups.
    if (hasRemovedModel) onChange(groups);
  });

  useEffect(() => {
    if (focusLastWhenCount.current !== value.length) return;
    focusLastWhenCount.current = null;
    const input = aliasInputs.current[value.length - 1];
    input?.focus();
    input?.select();
  }, [value.length]);

  function addGroup() {
    const used = new Set(groups.map((g) => g.alias));
    let alias = "group";
    for (let n = 2; used.has(alias); n++) alias = `group-${n}`;
    focusLastWhenCount.current = groups.length + 1;
    onChange([...groups, { alias, models: [] }]);
  }

  function removeGroup(index: number) {
    onChange(groups.filter((_, i) => i !== index));
    // The button that was clicked is about to disappear: put the cursor on one that stays.
    addButton.current?.focus();
  }

  function replaceGroup(index: number, group: Group) {
    onChange(groups.map((g, i) => (i === index ? group : g)));
  }

  return (
    <section aria-labelledby={`${idPrefix}-title`} className="space-y-4">
      <h3 id={`${idPrefix}-title`} className="text-base font-semibold">
        Groups
      </h3>

      <div role="note" className="rounded-lg border border-dashed p-3 text-sm">
        Everyone can use the <strong>webui</strong> group: it is created automatically with access
        to every model, so you do not add it here. If you remove a model, it is also removed from
        the groups that had it.
      </div>

      {noGroupsIssue ? (
        <p role="alert" className="text-destructive text-sm">
          {noGroupsIssue.message}
        </p>
      ) : null}

      {groups.length > 0 ? (
        <ul aria-label="Groups" className="space-y-3">
          {groups.map((group, index) => (
            <GroupRow
              key={index}
              idPrefix={`${idPrefix}-${index}`}
              number={index + 1}
              group={group}
              models={knownModels}
              aliasIssues={issues.filter((i) => i.path[0] === index && i.path[1] === "alias")}
              modelIssues={issues.filter((i) => i.path[0] === index && i.path[1] === "models")}
              aliasInput={(element) => {
                aliasInputs.current[index] = element;
              }}
              onRename={(alias) => replaceGroup(index, { ...group, alias })}
              onToggleModel={(alias, on) => {
                const selected = new Set(group.models);
                if (on) selected.add(alias);
                else selected.delete(alias);
                // In the order of the list of models, whichever was ticked first.
                replaceGroup(index, {
                  ...group,
                  models: knownModels.filter((m) => selected.has(m)),
                });
              }}
              onRemove={() => removeGroup(index)}
            />
          ))}
        </ul>
      ) : null}

      <Button ref={addButton} type="button" variant="outline" onClick={addGroup}>
        <Plus aria-hidden="true" />
        Add a group
      </Button>
    </section>
  );
}

/** One group: its alias, the models it may use, and what is wrong with either. */
function GroupRow({
  idPrefix,
  number,
  group,
  models,
  aliasIssues,
  modelIssues,
  aliasInput,
  onRename,
  onToggleModel,
  onRemove,
}: {
  idPrefix: string;
  /** Its place in the list, counting from 1: how it is told apart from the others. */
  number: number;
  group: Group;
  models: readonly string[];
  aliasIssues: GroupIssue[];
  modelIssues: GroupIssue[];
  aliasInput: (element: HTMLInputElement | null) => void;
  onRename: (alias: string) => void;
  onToggleModel: (alias: string, on: boolean) => void;
  onRemove: () => void;
}) {
  const aliasId = `${idPrefix}-alias`;
  const aliasErrorId = `${aliasId}-error`;

  return (
    <li aria-label={`Group ${number}`} className="space-y-3 rounded-xl border p-4">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1 space-y-1.5">
          <label htmlFor={aliasId} className="text-sm font-medium">
            Group alias<span className="sr-only"> of group {number}</span>
          </label>
          <input
            id={aliasId}
            ref={aliasInput}
            value={group.alias}
            onChange={(event) => onRename(event.target.value)}
            aria-invalid={aliasIssues.length > 0 || undefined}
            aria-describedby={aliasIssues.length > 0 ? aliasErrorId : undefined}
            autoComplete="off"
            spellCheck={false}
            className="border-input bg-background focus-visible:border-ring focus-visible:ring-ring/50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 h-10 w-full rounded-lg border px-3 text-base transition-colors outline-none focus-visible:ring-3 aria-invalid:ring-3 sm:text-sm"
          />
          {aliasIssues.length > 0 ? (
            <p id={aliasErrorId} role="alert" className="text-destructive text-sm">
              {aliasIssues.map((issue) => issue.message).join(" ")}
            </p>
          ) : null}
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="mt-7"
          aria-label={`Remove group ${number}${group.alias ? ` (${group.alias})` : ""}`}
          onClick={onRemove}
        >
          Remove
        </Button>
      </div>

      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">Models this group may use</legend>
        {models.length === 0 ? (
          <p className="text-muted-foreground text-sm">No models yet: add a chat model first.</p>
        ) : (
          <ul className="space-y-1.5">
            {models.map((alias) => (
              <li key={alias}>
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={group.models.includes(alias)}
                    onChange={(event) => onToggleModel(alias, event.target.checked)}
                  />
                  <span>{alias}</span>
                </label>
              </li>
            ))}
          </ul>
        )}
        {modelIssues.map((issue) => (
          <p key={issue.path.join(".")} role="alert" className="text-destructive text-sm">
            {issue.message}
          </p>
        ))}
      </fieldset>
    </li>
  );
}
