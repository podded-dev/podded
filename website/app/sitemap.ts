import type { MetadataRoute } from "next";
import { getAllBlogPosts } from "@/lib/blog";
import { site } from "@/lib/site";

export const dynamic = "force-static";

export default function sitemap(): MetadataRoute.Sitemap {
  const pages = ["/", "/privacy", "/legal", "/blog"].map((path) => ({ url: `${site.url}${path}` }));
  const posts = getAllBlogPosts().map((post) => ({
    url: `${site.url}/blog/${post.slug}`,
    lastModified: post.date,
  }));
  return [...pages, ...posts];
}
