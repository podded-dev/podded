// The model library: the models a client may pick, with what a person needs to choose one. A
// versioned list in the repository, not a database: adding a model is one entry here plus its
// licence check, reviewed like any other change. (The `model_catalog` table of the first schema was dropped.)
//
// PROVISIONAL (ticket #130): the owner picks the final tiers after quality and CPU speed tests.
// Until then the list holds the models the owner chose to test (the ones above 16 GB of RAM were removed: they ran out of memory); the first one is the installer's default. Nothing here is a promise that a model is good, only that its licence was read.
//
// Where the values come from:
//   license, licenseUrl  the model's own card, read on `licenseCheckedOn`. Gemma 4, Qwen 3 and Qwen 3.5:
//                        Apache-2.0 on their huggingface.co cards (the Ollama
//                        pages state no licence). nomic-embed-text: Apache-2.0, Apache-2.0 on the Ollama v1.5 page
//                        and Nomic's model card (checked 2026-11-06).
//   sizeGb               the download size Ollama shows for the tag (the top of its range when it shows one).
//   minRamGb             OUR ESTIMATE of the memory the model needs on a CPU (size plus room for the
//                        runtime and a working context). Nobody publishes it. Adjust it when a real
//                        machine says otherwise.
//   speedHint            OUR ESTIMATE for a CPU-only machine, in words. Not measured yet.
//
// Order matters: the first chat model is the default of a new installation (lib/settings/defaults.ts).
// Keep it the model the installer ships (installer/chart/values.yaml).

import type { Hardware } from "@/lib/contracts";

export const CATALOG_VERSION = "2026-11-13";

/** The values the catalogue allows, in one place for code and tests. */
export const CATALOG_KINDS = ["chat", "embedding"] as const;
export const COMMERCIAL_USES = ["yes", "restricted", "unknown"] as const;
export const USE_LABELS = ["Fast", "Balanced", "Deep", "Vision", "Embeddings", "Code"] as const;

export type CatalogKind = (typeof CATALOG_KINDS)[number];
export type CommercialUse = (typeof COMMERCIAL_USES)[number];
export type UseLabel = (typeof USE_LABELS)[number];

export type CatalogModel = {
  /** Same as `alias`: the list has no database id. */
  id: string;
  /** The name a client sees and settings refer to (Contract 1: `alias`). */
  alias: string;
  /** What Ollama calls it: what the agent pulls. */
  ollamaName: string;
  displayName: string;
  kind: CatalogKind;
  useLabel: UseLabel;
  /** One sentence: what it is good for. */
  goodFor: string;
  /** The languages it handles well, in words. */
  languages: string;
  /** Our ESTIMATE of the speed on a CPU-only machine (the installer cannot use a GPU yet). */
  speedHint: string;
  /**
   * The licence as named on the model's own card, its link, and the day a person read it
   * (YYYY-MM-DD). The form copes with a missing value; the catalogue test does not allow one in the list.
   */
  license: string | null;
  licenseUrl: string | null;
  licenseCheckedOn: string | null;
  commercialUse: CommercialUse;
  /** True once a person has checked `license` and `commercialUse` against the official page. */
  licenseVerified: boolean;
  /** Our ESTIMATE of the memory a machine needs on a CPU, in GB: show it as an estimate. */
  minRamGb: number | null;
  /** The download size, in GB. */
  sizeGb: number | null;
};

/** Licence read on the model's Hugging Face card (the Ollama pages state none). */
const apache = (licenseUrl: string) => ({
  license: "Apache-2.0",
  licenseUrl,
  licenseCheckedOn: "2026-11-12",
  commercialUse: "yes" as const,
  licenseVerified: true,
});

const entries: Omit<CatalogModel, "id">[] = [
  {
    alias: "qwen3.5-9b",
    ollamaName: "qwen3.5:9b",
    displayName: "Qwen 3.5 9B",
    kind: "chat",
    useLabel: "Balanced",
    goodFor: "General chat, reasoning, code and questions about documents, and it can read images.",
    languages: "201 languages and dialects, French and English among the better ones",
    speedHint: "Moderate on a CPU (estimate): a few words per second.",
    ...apache("https://huggingface.co/Qwen/Qwen3.5-9B"),
    minRamGb: 10,
    sizeGb: 7.6,
  },
  {
    alias: "qwen3.5-4b",
    ollamaName: "qwen3.5:4b",
    displayName: "Qwen 3.5 4B",
    kind: "chat",
    useLabel: "Fast",
    goodFor: "Quick answers, summaries and rewriting on a small machine, and it can read images.",
    languages: "201 languages and dialects, French and English among the better ones",
    speedHint: "Fast on a CPU (estimate): answers appear within a few seconds.",
    ...apache("https://huggingface.co/Qwen/Qwen3.5-4B"),
    minRamGb: 6,
    sizeGb: 4,
  },
  {
    alias: "gemma4-12b",
    ollamaName: "gemma4:12b",
    displayName: "Gemma 4 12B",
    kind: "chat",
    useLabel: "Balanced",
    goodFor: "Long documents (256K context) while leaving memory free for other things.",
    languages: "Many languages; French and English among the better ones",
    speedHint: "Slow on a CPU (estimate): a word or two per second.",
    ...apache("https://huggingface.co/google/gemma-4-12b-it"),
    minRamGb: 12,
    sizeGb: 8,
  },
  {
    alias: "qwen3-8b",
    ollamaName: "qwen3:8b",
    displayName: "Qwen 3 8B",
    kind: "chat",
    useLabel: "Balanced",
    goodFor: "A small all-round model for a machine with 16 GB of RAM.",
    languages: "Many languages; French and English among the better ones",
    speedHint: "Moderate on a CPU (estimate): a few words per second.",
    ...apache("https://huggingface.co/Qwen/Qwen3-8B"),
    minRamGb: 8,
    sizeGb: 5.2,
  },
  {
    alias: "qwen3-4b",
    ollamaName: "qwen3:4b",
    displayName: "Qwen 3 4B",
    kind: "chat",
    useLabel: "Fast",
    goodFor: "Quick answers on a small machine.",
    languages: "Many languages; weaker than the larger models",
    speedHint: "Fast on a CPU (estimate): several words per second.",
    ...apache("https://huggingface.co/Qwen/Qwen3-4B"),
    minRamGb: 6,
    sizeGb: 2.5,
  },
  {
    alias: "gemma4-e4b",
    ollamaName: "gemma4:e4b",
    displayName: "Gemma 4 E4B",
    kind: "chat",
    useLabel: "Fast",
    goodFor: "A small Gemma for machines with 16 GB of RAM.",
    languages: "Many languages; French and English among the better ones",
    speedHint: "Fast on a CPU (estimate): several words per second.",
    ...apache("https://huggingface.co/google/gemma-4-E4B-it"),
    minRamGb: 12,
    sizeGb: 9.5,
  },
  {
    alias: "gemma4-e2b",
    ollamaName: "gemma4:e2b",
    displayName: "Gemma 4 E2B",
    kind: "chat",
    useLabel: "Fast",
    goodFor: "The smallest Gemma, for very small machines.",
    languages: "Many languages; weaker than the larger models",
    speedHint: "Fast on a CPU (estimate): several words per second.",
    ...apache("https://huggingface.co/google/gemma-4-E2B-it"),
    minRamGb: 10,
    sizeGb: 7.5,
  },
  {
    alias: "nomic-embed-text",
    ollamaName: "nomic-embed-text",
    displayName: "Nomic Embed Text v1.5",
    kind: "embedding",
    useLabel: "Embeddings",
    goodFor: "Finds the passages of your documents that match a question.",
    languages: "Best in English",
    speedHint: "Fast on a CPU (estimate).",
    license: "Apache-2.0",
    licenseUrl: "https://ollama.com/library/nomic-embed-text:v1.5",
    licenseCheckedOn: "2026-11-06",
    commercialUse: "yes",
    licenseVerified: true,
    minRamGb: 1,
    sizeGb: 0.27,
  },
];

export const MODEL_CATALOG: readonly CatalogModel[] = entries.map((e) => ({ ...e, id: e.alias }));

/** Every model: chat models first, then embedding ones, in the order of the list. */
export function listCatalog(): CatalogModel[] {
  return [...MODEL_CATALOG];
}

// ---------------------------------------------------------------- does it fit this machine?

/** What a machine reports (Contract 2 `hardware`), as the library needs it. */
export type MachineHardware = Hardware;

export type FitBadge = "fits" | "tight" | "too-big" | "unknown";
export type Fit = {
  badge: FitBadge;
  /** Why, in plain words; null when it fits or is unknown. */ reason: string | null;
};

/** Free disk needed per GB of download: the file, plus room while it is unpacked. */
const DISK_FACTOR_TIGHT = 1.5;
const DISK_FACTOR_FITS = 2.5;
/** RAM: `minRamGb` already holds the runtime and a context; this keeps room for the system itself. */
const RAM_FACTOR_FITS = 1.25;

/** Megabytes as "16 GB" (one decimal at most). */
export const formatGb = (mb: number) => `${Math.round((mb / 1024) * 10) / 10} GB`;

/**
 * Whether a model fits a machine, from its reported RAM and free disk, with a safety margin. Only
 * the CPU memory counts: GPU memory is not used until the installer supports GPUs. `null` hardware
 * (the machine has not reported yet) is "unknown". Nothing here blocks a model: "too-big" asks for
 * a confirmation that states the reason.
 */
export function fitFor(model: CatalogModel, hardware: MachineHardware | null): Fit {
  if (hardware === null || model.minRamGb === null || model.sizeGb === null)
    return { badge: "unknown", reason: null };

  const needRamMb = model.minRamGb * 1024;
  const needDiskMb = model.sizeGb * 1024;
  const reasons: string[] = [];
  let badge: FitBadge = "fits";

  if (hardware.ram_mb < needRamMb) {
    badge = "too-big";
    reasons.push(
      `it needs about ${model.minRamGb} GB of RAM and this machine has ${formatGb(hardware.ram_mb)}`,
    );
  } else if (hardware.ram_mb < needRamMb * RAM_FACTOR_FITS) {
    badge = "tight";
    reasons.push(
      `it needs about ${model.minRamGb} GB of RAM and this machine has only ${formatGb(hardware.ram_mb)}, so little is left for anything else`,
    );
  }

  if (hardware.disk_free_mb < needDiskMb * DISK_FACTOR_TIGHT) {
    badge = "too-big";
    reasons.push(
      `it takes ${model.sizeGb} GB of disk and this machine has ${formatGb(hardware.disk_free_mb)} free`,
    );
  } else if (hardware.disk_free_mb < needDiskMb * DISK_FACTOR_FITS) {
    if (badge === "fits") badge = "tight";
    reasons.push(
      `it takes ${model.sizeGb} GB of disk and this machine has only ${formatGb(hardware.disk_free_mb)} free`,
    );
  }

  return { badge, reason: reasons.length === 0 ? null : `Because ${reasons.join(", and ")}.` };
}
