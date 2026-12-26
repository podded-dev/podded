import { createFromSource } from "fumadocs-core/search/server";
import { source } from "@/lib/source";

export const revalidate = false;

// Written once at build time as a static file; the browser searches it with Orama.
export const { staticGET: GET } = createFromSource(source, { language: "english" });
