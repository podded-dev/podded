import { describe, expect, it } from "vitest";

import type { CatalogModel } from "@/lib/catalog";
import { settingsSchema } from "@/lib/contracts";

import { defaultSettings } from "./defaults";

const model = (overrides: Partial<CatalogModel>): CatalogModel => ({
  id: "id",
  alias: "alias",
  ollamaName: "name",
  displayName: "Name",
  kind: "chat",
  useLabel: "Fast",
  goodFor: "Good for tests.",
  languages: "English",
  speedHint: "Fast on a CPU (estimate).",
  licenseUrl: null,
  licenseCheckedOn: null,
  license: null,
  commercialUse: "unknown",
  licenseVerified: false,
  minRamGb: null,
  sizeGb: null,
  ...overrides,
});

const CATALOG = [
  model({ alias: "qwen-0.5b", ollamaName: "qwen2.5:0.5b" }),
  model({ alias: "qwen-1.5b", ollamaName: "qwen2.5:1.5b" }),
  model({ alias: "embed", ollamaName: "nomic-embed-text", kind: "embedding" }),
];

describe("defaultSettings", () => {
  it("starts a new installation with the first chat model, the embedding model and one group", () => {
    const settings = defaultSettings(CATALOG);
    expect(settings).toEqual({
      models: {
        chat: [{ alias: "qwen-0.5b", ollama: "qwen2.5:0.5b" }],
        embedding: { alias: "embed", ollama: "nomic-embed-text" },
      },
      groups: [{ alias: "default", models: ["qwen-0.5b", "embed"] }],
    });
    expect(settingsSchema.safeParse(settings).success).toBe(true);
  });

  it("is null when the catalog cannot make valid settings", () => {
    expect(defaultSettings([])).toBeNull();
    expect(defaultSettings(CATALOG.filter((m) => m.kind === "chat"))).toBeNull();
    expect(defaultSettings(CATALOG.filter((m) => m.kind === "embedding"))).toBeNull();
  });
});
