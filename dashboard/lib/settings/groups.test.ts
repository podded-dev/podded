import { describe, expect, it } from "vitest";

import type { Group } from "@/lib/contracts";

import { dropUnknownModels } from "./groups";

const groups: Group[] = [
  { alias: "hr", models: ["qwen-1.5b", "embed"] },
  { alias: "it", models: ["qwen-0.5b", "embed"] },
];

describe("dropUnknownModels", () => {
  it("removes a model that no longer exists from every group that had it", () => {
    expect(dropUnknownModels(groups, ["qwen-1.5b", "embed"])).toEqual([
      { alias: "hr", models: ["qwen-1.5b", "embed"] },
      { alias: "it", models: ["embed"] },
    ]);
  });

  it("keeps every group, even one left with no models, and keeps the order", () => {
    const result = dropUnknownModels(groups, ["embed"]);
    expect(result.map((g) => g.alias)).toEqual(["hr", "it"]);
    expect(result.map((g) => g.models)).toEqual([["embed"], ["embed"]]);
    expect(dropUnknownModels(groups, [])).toEqual([
      { alias: "hr", models: [] },
      { alias: "it", models: [] },
    ]);
  });

  it("changes nothing when every model still exists", () => {
    expect(dropUnknownModels(groups, ["qwen-1.5b", "qwen-0.5b", "embed"])).toEqual(groups);
  });

  it("does not change what it was given", () => {
    const input = structuredClone(groups);
    Object.freeze(input);
    input.forEach((g) => Object.freeze(g.models));
    expect(() => dropUnknownModels(input, ["embed"])).not.toThrow();
    expect(input).toEqual(groups);
  });

  it("accepts any collection of aliases", () => {
    expect(dropUnknownModels(groups, new Set(["embed"]))[0].models).toEqual(["embed"]);
  });

  it("handles no groups", () => {
    expect(dropUnknownModels([], ["embed"])).toEqual([]);
  });
});
