import type { Metadata } from "next";
import Link from "next/link";
import { formatPostDate, getAllBlogPosts } from "@/lib/blog";
import { BlogFooter, BlogHeader } from "./chrome";

const description =
  "How Podded is built, and the thinking behind it: isolation, egress control and running AI coding agents on your own machine.";

export const metadata: Metadata = {
  title: "Blog",
  description,
  alternates: { canonical: "/blog" },
  openGraph: { title: "Podded blog", description, url: "/blog", type: "website" },
};

export default function BlogIndex() {
  const posts = getAllBlogPosts();

  return (
    <>
      <a
        href="#main"
        className="focus:bg-card sr-only focus:not-sr-only focus:absolute focus:top-4 focus:left-4 focus:z-10 focus:rounded-md focus:px-3 focus:py-2"
      >
        Skip to content
      </a>

      <BlogHeader />

      <main id="main" className="mx-auto max-w-3xl px-5 py-16 sm:py-20">
        <p className="text-brand-text font-mono text-xs tracking-[0.14em] uppercase">Blog</p>
        <h1 className="mt-3 text-4xl font-semibold tracking-tight text-balance sm:text-5xl">
          Notes from inside the pod
        </h1>
        <p className="text-muted-foreground mt-5 max-w-2xl text-lg">{description}</p>

        <ul className="mt-16 grid gap-12">
          {posts.map((post) => (
            <li key={post.slug}>
              <article>
                <p className="text-muted-foreground font-mono text-xs tracking-wide">
                  <time dateTime={post.date}>{formatPostDate(post.date)}</time>
                  <span aria-hidden="true" className="text-border mx-2">
                    /
                  </span>
                  {post.readingTime} min read
                </p>
                <h2 className="mt-3 text-2xl font-semibold tracking-tight text-balance sm:text-3xl">
                  <Link href={`/blog/${post.slug}`} className="hover:text-brand-text">
                    {post.title}
                  </Link>
                </h2>
                <p className="text-muted-foreground mt-4 leading-relaxed">{post.excerpt}</p>
                <Link
                  href={`/blog/${post.slug}`}
                  className="text-brand-text hover:text-brand-text/80 mt-5 inline-flex items-center gap-1.5 text-sm font-medium"
                >
                  Read the article
                  <span aria-hidden="true">→</span>
                </Link>
              </article>
            </li>
          ))}
        </ul>
      </main>

      <BlogFooter />
    </>
  );
}
