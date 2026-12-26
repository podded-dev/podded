import type { Group } from "@/lib/contracts";

/**
 * The groups with every model that no longer exists taken out of them. Groups name models by alias,
 * so when a chat model is removed (or the catalog loses one) the settings page runs this before it
 * validates or saves: otherwise the contract rightly refuses a group that names a model that is gone.
 * Groups themselves stay, even when they are left with no models: the groups form then asks for one, and the contract refuses to save it.
 */
export function dropUnknownModels(
  groups: readonly Group[],
  modelAliases: Iterable<string>,
): Group[] {
  const known = new Set(modelAliases);
  return groups.map((group) => ({
    alias: group.alias,
    models: group.models.filter((alias) => known.has(alias)),
  }));
}
