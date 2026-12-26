/**
 * The docs' top-level sections, in navigation order, after NVIDIA OpenShell's docs
 * (https://docs.nvidia.com/openshell/latest/about/overview). Each is one page or folder under
 * `content/docs/`, named by its slug.
 */
export const sections = [
  { slug: "get-started", title: "Get started" },
  { slug: "how-it-works", title: "How it works" },
  { slug: "guides", title: "Guides" },
  { slug: "troubleshooting", title: "Troubleshooting" },
  { slug: "reference", title: "Reference" },
] as const;

export type Section = (typeof sections)[number];

/**
 * The sections that have a page, in navigation order. An empty section is never shown: the root
 * `meta.json` and the home page's cards list exactly these (`content.test.ts` checks both).
 */
export function publishedSections(hasPage: (slug: string) => boolean): Section[] {
  return sections.filter((section) => hasPage(section.slug));
}
