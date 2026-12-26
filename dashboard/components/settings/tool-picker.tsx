"use client";

import { useId } from "react";

import type { CatalogTool } from "@/lib/tool-catalog";

/**
 * Pick several tools from the tool catalog: one checkbox per tool, with its version and the space it
 * takes in a pod. Controlled: it shows `value` (tool aliases) and calls `onChange` with the new
 * list, a ticked tool going last. A tool in `value` that is not in the catalog (an older version
 * named it) stays listed, marked, so it can be unticked; it is never added. Ticking a tool's previous
 * version unticks its current one, and the other way round: a pod can have only one of them.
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
  const totalMb = tools
    .filter((tool) => value.includes(tool.alias))
    .reduce((sum, tool) => sum + tool.sizeMb, 0);

  /** The tool an alias is a version of: a previous version's current one, otherwise itself. */
  const currentAliasOf = (alias: string) =>
    tools.find((tool) => tool.alias === alias)?.previousOf ?? alias;

  function toggle(alias: string, on: boolean) {
    const current = currentAliasOf(alias);
    onChange(
      on
        ? [...value.filter((a) => currentAliasOf(a) !== current), alias]
        : value.filter((a) => a !== alias),
    );
  }

  return (
    <fieldset className="space-y-2" aria-describedby={`${idPrefix}-total`}>
      <legend className="text-sm font-medium">Tools</legend>
      <ul className="grid gap-2 sm:grid-cols-2">
        {tools.map((tool) => (
          <li key={tool.alias}>
            <label className="has-checked:border-primary flex cursor-pointer items-start gap-3 rounded-lg border p-3 text-sm">
              <input
                type="checkbox"
                className="mt-0.5 size-4"
                checked={value.includes(tool.alias)}
                onChange={(event) => toggle(tool.alias, event.target.checked)}
              />
              <span className="min-w-0">
                <span className="font-medium">
                  {tool.name}
                  {tool.previousOf ? " (previous version)" : null}
                </span>{" "}
                <span className="text-muted-foreground tabular-nums">{tool.version}</span>
                <span className="text-muted-foreground block text-xs">
                  {tool.kind === "agent" ? "AI coding agent" : "Language runtime"} ·{" "}
                  <span className="tabular-nums">{tool.sizeMb} MB</span> · {tool.license}
                </span>
              </span>
            </label>
          </li>
        ))}
        {unknown.map((alias) => (
          <li key={alias}>
            <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-dashed p-3 text-sm">
              <input
                type="checkbox"
                className="mt-0.5 size-4"
                checked
                onChange={() => toggle(alias, false)}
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
        {value.length === 0
          ? "No tool selected: pods get only the shell and git."
          : `${value.length} selected, ${totalMb} MB in each pod.`}
      </p>
    </fieldset>
  );
}
