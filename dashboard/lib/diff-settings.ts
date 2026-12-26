import type { Settings } from "@/lib/contracts";

export type SettingsDiff = {
  /** Human-readable changes, in the order a person reads them: models, then groups. */
  changes: string[];
  /** Ollama names of the models added, which the machine has to download. */
  requiresDownload: string[];
};

type Model = { alias: string; ollama: string };

/** Every model of the settings (chat and embedding), keyed by alias and Ollama name. */
function modelsOf(settings: Settings | null): Map<string, Model> {
  const models = new Map<string, Model>();
  if (!settings) return models;
  for (const model of [...settings.models.chat, settings.models.embedding]) {
    models.set(`${model.alias}\u0000${model.ollama}`, model);
  }
  return models;
}

function groupsOf(settings: Settings | null): Map<string, readonly string[]> {
  return new Map((settings?.groups ?? []).map((group) => [group.alias, group.models]));
}

/**
 * What saving `next` over `previous` changes, for the confirmation step. `previous` is null for the
 * first version, where everything counts as added. A model whose Ollama name changed under the same
 * alias is a removal plus an addition: the machine pulls a different model.
 */
export function diffSettings(previous: Settings | null, next: Settings): SettingsDiff {
  const changes: string[] = [];
  const requiresDownload: string[] = [];

  const before = modelsOf(previous);
  const after = modelsOf(next);
  for (const [key, model] of before) {
    if (!after.has(key)) changes.push(`Model "${model.alias}" removed`);
  }
  for (const [key, model] of after) {
    if (before.has(key)) continue;
    changes.push(`Model "${model.alias}" added`);
    requiresDownload.push(model.ollama);
  }

  const groupsBefore = groupsOf(previous);
  const groupsAfter = groupsOf(next);
  for (const alias of groupsBefore.keys()) {
    if (!groupsAfter.has(alias)) changes.push(`Group "${alias}" removed`);
  }
  for (const [alias, models] of groupsAfter) {
    const old = groupsBefore.get(alias);
    if (!old) {
      changes.push(`Group "${alias}" added`);
      continue;
    }
    const gained = models.filter((m) => !old.includes(m));
    const lost = old.filter((m) => !models.includes(m));
    if (gained.length === 0 && lost.length === 0) continue;
    const parts = [
      gained.length > 0 ? `added ${gained.join(", ")}` : null,
      lost.length > 0 ? `removed ${lost.join(", ")}` : null,
    ].filter((part) => part !== null);
    changes.push(`Group "${alias}" models changed: ${parts.join(", ")}`);
  }

  return { changes, requiresDownload };
}
