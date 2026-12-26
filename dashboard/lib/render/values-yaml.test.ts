import { describe, expect, it } from "vitest";

import type { Settings } from "@/lib/contracts";

import { example, goldenValuesModelsYaml, renderCases } from "./golden.test-helper";
import { renderValuesYaml } from "./values-yaml";

const withModels = (
  chat: Settings["models"]["chat"],
  embedding = example().models.embedding,
): Settings => ({
  models: { chat, embedding },
  groups: [{ alias: "hr", models: [chat[0].alias, embedding.alias] }],
});

describe("renderValuesYaml", () => {
  it("renders exactly the golden models block for the Contract 1 example", () => {
    expect(renderValuesYaml(example())).toBe(goldenValuesModelsYaml());
  });

  it.each(renderCases())(
    "renders exactly the shared fixture: $name",
    ({ settings, valuesModelsYaml }) => {
      expect(renderValuesYaml(settings)).toBe(valuesModelsYaml);
    },
  );

  it("gives the same bytes for the same input, every time", () => {
    expect(renderValuesYaml(example())).toBe(renderValuesYaml(structuredClone(example())));
  });

  it("keeps the chat models in the order given", () => {
    const text = renderValuesYaml(
      withModels([
        { alias: "zeta", ollama: "z:1" },
        { alias: "alpha", ollama: "a:1" },
      ]),
    );
    expect(text.indexOf("alias: zeta")).toBeLessThan(text.indexOf("alias: alpha"));
  });

  it("quotes a value that YAML would read as something other than text", () => {
    // 123 is a number, true a boolean, null nothing, and 7:30 a time in YAML 1.1.
    const text = renderValuesYaml(
      withModels(
        [
          { alias: "123", ollama: "7:30" },
          { alias: "true", ollama: "null" },
        ],
        { alias: "yes", ollama: "nomic-embed-text" },
      ),
    );
    expect(text).toBe(
      [
        "models:",
        "  chat:",
        '    - alias: "123"',
        '      ollama: "7:30"',
        '    - alias: "true"',
        '      ollama: "null"',
        "  embedding:",
        '    alias: "yes"',
        "    ollama: nomic-embed-text",
        "",
      ].join("\n"),
    );
  });

  it("leaves ordinary names unquoted, as the chart's own values.yaml does", () => {
    expect(renderValuesYaml(example())).not.toContain('"');
  });

  it("ends with a newline and has no trailing spaces", () => {
    const text = renderValuesYaml(example());
    expect(text.endsWith("\n")).toBe(true);
    expect(text).not.toMatch(/[ \t]\n/);
  });

  it("does not change its input", () => {
    const input = example();
    renderValuesYaml(input);
    expect(input).toEqual(example());
  });

  it.each([
    ["no chat model", { ...example(), models: { ...example().models, chat: [] } }],
    ["an alias that is not valid", withModels([{ alias: "Bad Alias", ollama: "a:1" }])],
    ["an Ollama name with YAML syntax in it", withModels([{ alias: "ok", ollama: "a\nb: c" }])],
    ["a group with no models", { ...example(), groups: [{ alias: "hr", models: [] }] }],
    [
      "a model twice in one group",
      { ...example(), groups: [{ alias: "hr", models: ["embed", "embed"] }] },
    ],
    ["an unknown field", { ...example(), extra: true }],
    ["something that is not settings", "models:"],
    ["nothing", null],
  ])("rejects settings that fail the contract: %s", (_name, bad) => {
    expect(() => renderValuesYaml(bad)).toThrow("The settings do not match the contract.");
  });
});
