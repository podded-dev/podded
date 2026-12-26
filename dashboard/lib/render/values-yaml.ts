import { parseSettings } from "./parse-settings";

// YAML 1.1 reads these as something other than text (booleans and null).
const NOT_TEXT = new Set(["y", "n", "yes", "no", "true", "false", "on", "off", "null"]);

/**
 * A name as a YAML value. The contract limits names to letters, digits and . _ : / @ - and makes
 * them start with a letter or digit, so plain text is safe except where YAML would read another type:
 * a value starting with a digit (123, 1.5, 7:30, 2026-11-06, 0x1f) or one of the words above. Those
 * are double-quoted (JSON escaping is valid YAML for these characters); ordinary names stay plain,
 * as in the chart's own values.yaml.
 */
function scalar(value: string): string {
  const ambiguous = /^[0-9]/.test(value) || NOT_TEXT.has(value.toLowerCase());
  return ambiguous ? JSON.stringify(value) : value;
}

/**
 * The `models:` block of the chart's values.yaml: the chat models in order, then the embedding
 * model. Only models: no group is in it (groups.txt carries those).
 *
 * Pure and deterministic: the same settings give the same bytes. Throws when the settings do not
 * match the contract, which also guarantees no name can carry YAML syntax into the file.
 */
export function renderValuesYaml(input: unknown): string {
  const { models } = parseSettings(input);

  return [
    "models:",
    "  chat:",
    ...models.chat.flatMap((m) => [
      `    - alias: ${scalar(m.alias)}`,
      `      ollama: ${scalar(m.ollama)}`,
    ]),
    "  embedding:",
    `    alias: ${scalar(models.embedding.alias)}`,
    `    ollama: ${scalar(models.embedding.ollama)}`,
    "",
  ].join("\n");
}
