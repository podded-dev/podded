import { describe, expect, it } from "vitest";

import type { Settings } from "@/lib/contracts";

import { diffSettings } from "./diff-settings";

const EMBED = { alias: "embed", ollama: "nomic-embed-text" };

function settings(
  overrides: Partial<{ chat: Settings["models"]["chat"]; groups: Settings["groups"] }> = {},
): Settings {
  return {
    models: {
      chat: overrides.chat ?? [{ alias: "qwen-1.5b", ollama: "qwen2.5:1.5b" }],
      embedding: EMBED,
    },
    groups: overrides.groups ?? [{ alias: "hr", models: ["qwen-1.5b", "embed"] }],
  };
}

describe("diffSettings", () => {
  it("lists everything as added for a first version and asks for every download", () => {
    expect(diffSettings(null, settings())).toEqual({
      changes: ['Model "qwen-1.5b" added', 'Model "embed" added', 'Group "hr" added'],
      requiresDownload: ["qwen2.5:1.5b", "nomic-embed-text"],
    });
  });

  it("reports nothing when the settings are the same", () => {
    expect(diffSettings(settings(), settings())).toEqual({ changes: [], requiresDownload: [] });
  });

  it("reports an added chat model and its download", () => {
    const next = settings({
      chat: [
        { alias: "qwen-1.5b", ollama: "qwen2.5:1.5b" },
        { alias: "qwen-0.5b", ollama: "qwen2.5:0.5b" },
      ],
    });
    expect(diffSettings(settings(), next)).toEqual({
      changes: ['Model "qwen-0.5b" added'],
      requiresDownload: ["qwen2.5:0.5b"],
    });
  });

  it("reports a removed chat model without a download", () => {
    const previous = settings({
      chat: [
        { alias: "qwen-1.5b", ollama: "qwen2.5:1.5b" },
        { alias: "qwen-0.5b", ollama: "qwen2.5:0.5b" },
      ],
    });
    expect(diffSettings(previous, settings())).toEqual({
      changes: ['Model "qwen-0.5b" removed'],
      requiresDownload: [],
    });
  });

  it("treats a changed Ollama name under the same alias as a removal and an addition", () => {
    const next = settings({ chat: [{ alias: "qwen-1.5b", ollama: "qwen2.5:3b" }] });
    expect(diffSettings(settings(), next)).toEqual({
      changes: ['Model "qwen-1.5b" removed', 'Model "qwen-1.5b" added'],
      requiresDownload: ["qwen2.5:3b"],
    });
  });

  it("reports added and removed groups", () => {
    const previous = settings({ groups: [{ alias: "hr", models: ["embed"] }] });
    const next = settings({ groups: [{ alias: "it", models: ["embed"] }] });
    expect(diffSettings(previous, next).changes).toEqual([
      'Group "hr" removed',
      'Group "it" added',
    ]);
  });

  it("reports the models a group gained and lost, ignoring order", () => {
    const chat = [
      { alias: "qwen-1.5b", ollama: "qwen2.5:1.5b" },
      { alias: "qwen-0.5b", ollama: "qwen2.5:0.5b" },
    ];
    const previous = settings({ chat, groups: [{ alias: "hr", models: ["qwen-1.5b", "embed"] }] });
    const next = settings({ chat, groups: [{ alias: "hr", models: ["embed", "qwen-0.5b"] }] });
    expect(diffSettings(previous, next)).toEqual({
      changes: ['Group "hr" models changed: added qwen-0.5b, removed qwen-1.5b'],
      requiresDownload: [],
    });
  });

  it("does not report a group whose models only changed order", () => {
    const previous = settings({ groups: [{ alias: "hr", models: ["qwen-1.5b", "embed"] }] });
    const next = settings({ groups: [{ alias: "hr", models: ["embed", "qwen-1.5b"] }] });
    expect(diffSettings(previous, next).changes).toEqual([]);
  });
});
