import { llms, loader } from "fumadocs-core/source";
import { metaSchema, pageSchema } from "fumadocs-core/source/schema";
import { defineDocs } from "fumadocs-mdx/macro";

const docs = defineDocs({
  dir: "content/docs",
  docs: { schema: pageSchema },
  meta: { schema: metaSchema },
});

// The docs are the whole site, so they sit at the root: docs.podded.dev/troubleshooting.
export const source = loader(docs.toFumadocsSource(), { baseUrl: "/" });

/** Where an agent reads a page as Markdown: `/llms.mdx/troubleshooting.md`. */
export function markdownUrl(url: string): string {
  return `/llms.mdx${url === "/" ? "/index" : url}.md`;
}

export const docsLlms = llms(source, {
  renderPage: async (page) => `# ${page.data.title} (${page.url})

${await page.data.getText("processed")}`,
  renderUrl: (item) => (/^\/.*\.(md|txt)$/.test(item.url) ? `/llms.mdx${item.url}` : item.url),
});
