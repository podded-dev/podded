import type { BaseLayoutProps } from "fumadocs-ui/layouts/shared";
import { Logo } from "@/components/logo";
import { site } from "./site";

export function baseOptions(): BaseLayoutProps {
  return {
    nav: { title: <Logo /> },
    links: [{ text: "podded.dev", url: site.websiteUrl, external: true }],
  };
}
