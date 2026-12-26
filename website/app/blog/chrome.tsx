import { SiteFooter } from "../site-footer";
import { SiteHeader } from "../site-header";

/** Header and footer for the blog pages: the home page's chrome, with the hero bits left out. */

export function BlogHeader() {
  return <SiteHeader page="blog" />;
}

export function BlogFooter() {
  return <SiteFooter page="blog" />;
}
