import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { formatPostDate, getAllBlogPosts, getBlogPost } from "@/lib/blog";
import { cta } from "@/lib/content";
import { BlogFooter, BlogHeader } from "../chrome";
import { SandboxingVsEgressControl } from "../posts/sandboxing-vs-egress-control";

/** Article bodies are components, not markdown: the diagrams are real markup with their own
 *  screen-reader summaries. A slug with no entry here 404s like any unknown post. */
const bodies: Record<string, () => ReactNode> = {
  "sandboxing-vs-egress-control": SandboxingVsEgressControl,
};

export function generateStaticParams() {
  return getAllBlogPosts().map((post) => ({ slug: post.slug }));
}

export async function generateMetadata({ params }: PageProps<"/blog/[slug]">): Promise<Metadata> {
  const { slug } = await params;
  const post = getBlogPost(slug);
  if (!post) return {};

  const url = `/blog/${post.slug}`;
  return {
    title: post.title,
    description: post.excerpt,
    alternates: { canonical: url },
    openGraph: {
      title: post.title,
      description: post.excerpt,
      url,
      type: "article",
      publishedTime: post.date,
    },
    twitter: { card: "summary_large_image", title: post.title, description: post.excerpt },
  };
}

export default async function BlogPostPage({ params }: PageProps<"/blog/[slug]">) {
  const { slug } = await params;
  const post = getBlogPost(slug);
  const Body = bodies[slug];
  if (!post || !Body) notFound();

  return (
    <>
      <a
        href="#main"
        className="focus:bg-card sr-only focus:not-sr-only focus:absolute focus:top-4 focus:left-4 focus:z-10 focus:rounded-md focus:px-3 focus:py-2"
      >
        Skip to content
      </a>

      <BlogHeader />

      <main id="main">
        <article className="mx-auto max-w-3xl px-5 py-16 sm:py-20">
          <header>
            <Link
              href="/blog"
              className="text-muted-foreground hover:text-brand-text inline-flex items-center gap-1.5 text-sm"
            >
              <span aria-hidden="true">←</span> All articles
            </Link>
            <h1 className="mt-6 text-4xl font-semibold tracking-tight text-balance sm:text-5xl sm:leading-[1.1]">
              {post.title}
            </h1>
            <p className="text-muted-foreground mt-5 text-lg text-balance">{post.subtitle}</p>
            <p className="text-muted-foreground border-border mt-8 border-t pt-6 font-mono text-xs tracking-wide">
              {post.author}
              <span aria-hidden="true" className="text-border mx-2">
                /
              </span>
              <time dateTime={post.date}>{formatPostDate(post.date)}</time>
              <span aria-hidden="true" className="text-border mx-2">
                /
              </span>
              {post.readingTime} min read
            </p>
          </header>

          <div className="mt-4">
            <Body />
          </div>

          <aside className="border-border bg-card mt-20 rounded-2xl border p-8 text-center">
            <h2 className="text-xl font-semibold tracking-tight">Try it on your own machine</h2>
            <p className="text-muted-foreground mx-auto mt-3 max-w-md text-sm leading-relaxed">
              Podded gives each developer a sealed pod with the repositories, tools and hosts their
              role allows.
            </p>
            <a
              href={cta.href}
              className="btn-hover bg-brand-gradient text-brand-foreground mt-6 inline-flex h-11 items-center justify-center rounded-full px-6 text-sm font-medium shadow-sm"
            >
              {cta.label}
            </a>
          </aside>
        </article>
      </main>

      <BlogFooter />
    </>
  );
}
