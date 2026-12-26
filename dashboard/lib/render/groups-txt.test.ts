import { describe, expect, it } from "vitest";

import type { Settings } from "@/lib/contracts";

import { example, goldenGroupsTxt, renderCases } from "./golden.test-helper";
import { renderGroupsTxt } from "./groups-txt";

const settings = (groups: Settings["groups"], chat = example().models.chat): Settings => ({
  models: { chat, embedding: example().models.embedding },
  groups,
});

describe("renderGroupsTxt", () => {
  it("renders exactly the golden file for the Contract 1 example", () => {
    expect(renderGroupsTxt(example())).toBe(goldenGroupsTxt());
  });

  it.each(renderCases())("renders exactly the shared fixture: $name", ({ settings, groupsTxt }) => {
    expect(renderGroupsTxt(settings)).toBe(groupsTxt);
  });

  it("gives the same bytes for the same input, every time", () => {
    expect(renderGroupsTxt(example())).toBe(renderGroupsTxt(structuredClone(example())));
  });

  it("adds webui last, with every chat alias in order and then the embedding alias", () => {
    const chat = [
      { alias: "zeta", ollama: "z:1" },
      { alias: "alpha", ollama: "a:1" },
    ];
    const lines = renderGroupsTxt(
      settings([{ alias: "g", models: ["alpha", "embed"] }], chat),
    ).split("\n");
    expect(lines.at(-2)).toBe("webui     zeta,alpha,embed");
    expect(lines.at(-1)).toBe("");
  });

  it("keeps the groups in the order given, and each group's models in the order given", () => {
    const text = renderGroupsTxt(
      settings([
        { alias: "b", models: ["qwen-0.5b", "embed"] },
        { alias: "a", models: ["embed", "qwen-1.5b"] },
      ]),
    );
    expect(text).toContain("b         qwen-0.5b,embed\na         embed,qwen-1.5b\n");
  });

  it("always leaves a space between the alias and its models, even for a 40-character alias", () => {
    const long = "a".repeat(40);
    const lines = renderGroupsTxt(settings([{ alias: long, models: ["embed"] }])).split("\n");
    expect(lines[1]).toBe(`${long} embed`);
    // The other lines line up with it.
    expect(lines[2]).toBe(`webui${" ".repeat(36)}qwen-1.5b,qwen-0.5b,embed`);
  });

  it("ends with a newline and has no trailing spaces", () => {
    const text = renderGroupsTxt(example());
    expect(text.endsWith("\n")).toBe(true);
    expect(text).not.toMatch(/[ \t]\n/);
  });

  it("does not change its input", () => {
    const input = example();
    renderGroupsTxt(input);
    expect(input).toEqual(example());
  });

  it.each([
    ["a reserved webui group", settings([{ alias: "webui", models: ["embed"] }])],
    ["a group naming a model that does not exist", settings([{ alias: "hr", models: ["ghost"] }])],
    ["no groups", settings([])],
    ["a group with no models", settings([{ alias: "hr", models: [] }])],
    ["a model twice in one group", settings([{ alias: "hr", models: ["embed", "embed"] }])],
    ["an unknown field", { ...example(), extra: true }],
    ["something that is not settings", "hr qwen"],
    ["nothing", undefined],
  ])("rejects settings that fail the contract: %s", (_name, bad) => {
    expect(() => renderGroupsTxt(bad)).toThrow("The settings do not match the contract.");
  });
});
