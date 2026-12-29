"use client";

import { useId } from "react";

import { Switch } from "@/components/ui/switch";
import type { CatalogTool } from "@/lib/tool-catalog";
import { cn } from "@/lib/utils";

/**
 * Pick several tools from the tool catalog: one card per tool, with the version in use and the space
 * it takes in a pod. Controlled: it shows `value` (tool aliases) and calls `onChange` with the new
 * list, the tool just changed going last. A tool's previous version is not a card of its own but a
 * switch in the card of its tool, once ticked: a pod can have only one of them, so `value` gets one
 * alias or the other. A tool in `value` that is not in the catalog (an older version named it) stays
 * listed, marked, so it can be unticked; it is never added.
 *
 * Used by a role, and by a pod that narrows or extends its role's tools (#153).
 */
export function ToolPicker({
  tools,
  value,
  onChange,
}: {
  tools: readonly CatalogTool[];
  value: readonly string[];
  onChange: (tools: string[]) => void;
}) {
  const idPrefix = useId();
  const known = new Set(tools.map((tool) => tool.alias));
  const unknown = value.filter((alias) => !known.has(alias));
  const cards = tools
    .filter((tool) => !tool.previousOf)
    .map((current) => {
      const previous = tools.find((tool) => tool.previousOf === current.alias);
      const usesPrevious = previous !== undefined && value.includes(previous.alias);
      return {
        current,
        previous,
        usesPrevious,
        inUse: usesPrevious ? previous : current,
        ticked: usesPrevious || value.includes(current.alias),
      };
    });
  const ticked = cards.filter((card) => card.ticked);
  const selectedCount = ticked.length + unknown.length;
  const totalMb = ticked.reduce((sum, card) => sum + card.inUse.sizeMb, 0);

  /** Puts `alias` last in the value in place of any version of the card's tool; null unticks the tool. */
  function setVersionInUse({ current, previous }: (typeof cards)[number], alias: string | null) {
    const others = value.filter((a) => a !== current.alias && a !== previous?.alias);
    onChange(alias === null ? others : [...others, alias]);
  }

  return (
    <fieldset className="space-y-2" aria-describedby={`${idPrefix}-total`}>
      <legend className="text-sm font-medium">Tools</legend>
      <ul className="grid gap-2 sm:grid-cols-2">
        {cards.map((card) => (
          <li
            key={card.current.alias}
            className={cn("rounded-lg border text-sm", card.ticked && "border-primary")}
          >
            <label className="flex cursor-pointer items-start gap-3 p-3">
              <input
                type="checkbox"
                className="mt-0.5 size-4"
                checked={card.ticked}
                onChange={(event) =>
                  setVersionInUse(card, event.target.checked ? card.current.alias : null)
                }
              />
              <span className="min-w-0">
                <span className="font-medium">{card.current.name}</span>{" "}
                <span className="text-muted-foreground tabular-nums">{card.inUse.version}</span>
                <span className="text-muted-foreground block text-xs">
                  {card.inUse.kind === "agent" ? "AI coding agent" : "Language runtime"} ·{" "}
                  <span className="tabular-nums">{card.inUse.sizeMb} MB</span> ·{" "}
                  {card.inUse.license}
                </span>
              </span>
            </label>
            {card.ticked && card.previous ? (
              <PreviousVersionSwitch
                tool={card.current}
                previous={card.previous}
                checked={card.usesPrevious}
                onChange={(alias) => setVersionInUse(card, alias)}
              />
            ) : null}
          </li>
        ))}
        {unknown.map((alias) => (
          <li key={alias}>
            <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-dashed p-3 text-sm">
              <input
                type="checkbox"
                className="mt-0.5 size-4"
                checked
                onChange={() => onChange(value.filter((a) => a !== alias))}
              />
              <span>
                <span className="font-medium">{alias}</span>
                <span className="text-muted-foreground block text-xs">
                  Not in the tool catalog: untick it to remove it.
                </span>
              </span>
            </label>
          </li>
        ))}
      </ul>
      <p id={`${idPrefix}-total`} className="text-muted-foreground text-xs">
        {selectedCount === 0
          ? "No tool selected: pods get only the shell and git."
          : `${selectedCount} selected, ${totalMb} MB in each pod.`}
      </p>
    </fieldset>
  );
}

/** In a ticked tool's card: whether to use its previous version. Calls `onChange` with the alias to use. */
function PreviousVersionSwitch({
  tool,
  previous,
  checked,
  onChange,
}: {
  tool: CatalogTool;
  previous: CatalogTool;
  checked: boolean;
  onChange: (alias: string) => void;
}) {
  const id = useId();
  return (
    <div className="flex items-start gap-3 border-t p-3">
      <Switch
        aria-labelledby={`${id}-label`}
        aria-describedby={`${id}-hint`}
        id={`${id}-switch`}
        checked={checked}
        onCheckedChange={(on) => onChange(on ? previous.alias : tool.alias)}
      />
      <div className="min-w-0">
        <label id={`${id}-label`} htmlFor={`${id}-switch`} className="cursor-pointer">
          Use the previous version <span className="sr-only">of {tool.name}</span>{" "}
          <span className="tabular-nums">({previous.version})</span>
        </label>
        <p id={`${id}-hint`} className="text-muted-foreground text-xs">
          A step back for when an update breaks something. It changes with each update.
        </p>
      </div>
    </div>
  );
}
