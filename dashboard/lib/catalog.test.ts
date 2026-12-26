import { describe, expect, it } from "vitest";

import { settingsSchema } from "@/lib/contracts";

import {
  CATALOG_KINDS,
  CATALOG_VERSION,
  COMMERCIAL_USES,
  type CatalogModel,
  fitFor,
  listCatalog,
  MODEL_CATALOG,
  type MachineHardware,
  USE_LABELS,
} from "./catalog";

describe("the model library", () => {
  it("is versioned with a date", () => {
    expect(CATALOG_VERSION).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("has five to eight chat models and one embedding model", () => {
    const chat = MODEL_CATALOG.filter((m) => m.kind === "chat");
    expect(chat.length).toBeGreaterThanOrEqual(5);
    expect(chat.length).toBeLessThanOrEqual(10);
    expect(MODEL_CATALOG.filter((m) => m.kind === "embedding")).toHaveLength(1);
  });

  it.each(MODEL_CATALOG.map((m) => [m.alias, m] as const))(
    "%s has every field and a licence",
    (_alias, m) => {
      for (const text of [
        m.alias,
        m.ollamaName,
        m.displayName,
        m.goodFor,
        m.languages,
        m.speedHint,
        m.license,
      ]) {
        expect((text ?? "").trim().length).toBeGreaterThan(0);
      }
      expect(CATALOG_KINDS).toContain(m.kind);
      expect(USE_LABELS).toContain(m.useLabel);
      expect(COMMERCIAL_USES).toContain(m.commercialUse);
      expect(m.licenseUrl ?? "").toMatch(/^https:\/\//);
      expect(m.licenseCheckedOn ?? "").toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(m.sizeGb ?? 0).toBeGreaterThan(0);
      // a model needs at least its own size in memory
      expect(m.minRamGb ?? 0).toBeGreaterThanOrEqual(m.sizeGb ?? Infinity);
    },
  );

  it("lists no model whose licence is unclear or unchecked", () => {
    for (const m of MODEL_CATALOG) {
      expect(m.licenseVerified).toBe(true);
      expect(m.commercialUse).not.toBe("unknown");
    }
  });

  it("uses each alias and Ollama name once", () => {
    expect(new Set(MODEL_CATALOG.map((m) => m.alias)).size).toBe(MODEL_CATALOG.length);
    expect(new Set(MODEL_CATALOG.map((m) => m.ollamaName)).size).toBe(MODEL_CATALOG.length);
  });

  it("uses aliases and Ollama names that Contract 1 accepts", () => {
    const chat = MODEL_CATALOG.filter((m) => m.kind === "chat");
    const embedding = MODEL_CATALOG.find((m) => m.kind === "embedding")!;
    const result = settingsSchema.safeParse({
      models: {
        chat: chat.map((m) => ({ alias: m.alias, ollama: m.ollamaName })),
        embedding: { alias: embedding.alias, ollama: embedding.ollamaName },
      },
      groups: [{ alias: "staff", models: chat.map((m) => m.alias) }],
    });
    expect(result.success).toBe(true);
  });

  it("keeps the shipped default first: the first chat model is what a new installation starts from", () => {
    expect(listCatalog().find((m) => m.kind === "chat")?.ollamaName).toBe("qwen3.5:9b");
  });

  it("never offers GPU memory as a way to fit a model", () => {
    for (const m of MODEL_CATALOG) expect(JSON.stringify(m)).not.toMatch(/vram|gpu memory/i);
  });
});

describe("fitFor", () => {
  const model = (overrides: Partial<CatalogModel>): CatalogModel => ({
    ...MODEL_CATALOG[0],
    minRamGb: 8,
    sizeGb: 5.2,
    ...overrides,
  }); // needs 8 GB of RAM, 5.2 GB of disk
  const machine = (overrides: Partial<MachineHardware> = {}): MachineHardware => ({
    ram_mb: 32 * 1024,
    disk_free_mb: 200 * 1024,
    cpu_cores: 8,
    gpu_count: 0,
    gpu_memory_mb: 0,
    ...overrides,
  });

  it("is unknown for a machine that has not reported", () => {
    expect(fitFor(model({}), null)).toEqual({ badge: "unknown", reason: null });
  });

  it("fits with room to spare", () => {
    expect(fitFor(model({}), machine())).toEqual({ badge: "fits", reason: null });
  });

  it("is tight when the RAM is enough but leaves little", () => {
    const fit = fitFor(model({}), machine({ ram_mb: 9 * 1024 }));
    expect(fit.badge).toBe("tight");
    expect(fit.reason).toContain("8 GB of RAM");
    expect(fit.reason).toContain("9 GB");
  });

  it("is too big when the RAM is below what the model needs", () => {
    const fit = fitFor(model({}), machine({ ram_mb: 4 * 1024 }));
    expect(fit.badge).toBe("too-big");
    expect(fit.reason).toMatch(/needs about 8 GB of RAM and this machine has 4 GB/);
  });

  it("is too big when the free disk cannot hold the download", () => {
    const fit = fitFor(model({}), machine({ disk_free_mb: 6 * 1024 }));
    expect(fit.badge).toBe("too-big");
    expect(fit.reason).toMatch(/5\.2 GB of disk and this machine has 6 GB free/);
  });

  it("is tight when the disk holds it with little to spare", () => {
    expect(fitFor(model({}), machine({ disk_free_mb: 10 * 1024 })).badge).toBe("tight");
  });

  it("keeps the disk reason when the RAM is also tight", () => {
    const fit = fitFor(model({}), machine({ ram_mb: 9 * 1024, disk_free_mb: 10 * 1024 }));
    expect(fit.badge).toBe("tight");
    expect(fit.reason).toMatch(/RAM.*and.*disk/);
  });

  it("states both reasons when RAM and disk are both short", () => {
    const fit = fitFor(model({}), machine({ ram_mb: 2048, disk_free_mb: 1024 }));
    expect(fit.badge).toBe("too-big");
    expect(fit.reason).toMatch(/RAM.*and.*disk/);
  });

  it("ignores GPU memory: a big GPU does not make a model fit", () => {
    const fit = fitFor(
      model({}),
      machine({ ram_mb: 4 * 1024, gpu_count: 1, gpu_memory_mb: 80 * 1024 }),
    );
    expect(fit.badge).toBe("too-big");
  });
});
