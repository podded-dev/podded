import { describe, expect, it } from "vitest";

import type { Settings } from "@/lib/contracts";

import { isSameSettings } from "./same-settings";

const base: Settings = {
  models: {
    chat: [
      { alias: "qwen-1.5b", ollama: "qwen2.5:1.5b" },
      { alias: "qwen-0.5b", ollama: "qwen2.5:0.5b" },
    ],
    embedding: { alias: "embed", ollama: "nomic-embed-text" },
  },
  groups: [
    { alias: "hr", models: ["qwen-1.5b", "embed"] },
    { alias: "it", models: ["qwen-0.5b", "embed"] },
  ],
};

describe("isSameSettings", () => {
  it("is true for equal settings, whatever the order of the keys of an object", () => {
    const reordered: Settings = {
      groups: base.groups.map((g) => ({ models: [...g.models], alias: g.alias })),
      models: {
        embedding: { ollama: "nomic-embed-text", alias: "embed" },
        chat: base.models.chat.map((m) => ({ ollama: m.ollama, alias: m.alias })),
      },
    };
    expect(isSameSettings(base, reordered)).toBe(true);
  });

  it("is false when the order of the chat models differs", () => {
    const next = { ...base, models: { ...base.models, chat: [...base.models.chat].reverse() } };
    expect(isSameSettings(base, next)).toBe(false);
  });

  it("is false when the order of the groups differs", () => {
    expect(isSameSettings(base, { ...base, groups: [...base.groups].reverse() })).toBe(false);
  });

  it("is false when the order of the models in a group differs", () => {
    const groups = [{ alias: "hr", models: ["embed", "qwen-1.5b"] }, base.groups[1]];
    expect(isSameSettings(base, { ...base, groups })).toBe(false);
  });

  it("is false when a value differs", () => {
    const groups = [{ alias: "hr", models: ["qwen-1.5b"] }, base.groups[1]];
    expect(isSameSettings(base, { ...base, groups })).toBe(false);
  });
});
