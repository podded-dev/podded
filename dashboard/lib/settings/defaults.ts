import type { CatalogModel } from "@/lib/catalog";
import type { Settings } from "@/lib/contracts";

/**
 * The settings a new installation starts from: the first chat model of the catalog, the embedding
 * model (fixed in V1) and one group that may use both. Null when the catalog has no chat model or
 * no embedding model, because valid settings cannot be made from it.
 */
export function defaultSettings(catalog: readonly CatalogModel[]): Settings | null {
  const chat = catalog.find((m) => m.kind === "chat");
  const embedding = catalog.find((m) => m.kind === "embedding");
  if (!chat || !embedding) return null;

  return {
    models: {
      chat: [{ alias: chat.alias, ollama: chat.ollamaName }],
      embedding: { alias: embedding.alias, ollama: embedding.ollamaName },
    },
    groups: [{ alias: "default", models: [chat.alias, embedding.alias] }],
  };
}
