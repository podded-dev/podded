import type { BaseLayoutProps } from "fumadocs-ui/layouts/shared";
import { site } from "./site";

export function baseOptions(): BaseLayoutProps {
  return {
    nav: { title: `${site.name} docs` },
    links: [{ text: "podded.dev", url: site.websiteUrl, external: true }],
  };
}
