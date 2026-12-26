export interface BlogPost {
  slug: string;
  title: string;
  /** The line under the title: states the tension the article resolves. */
  subtitle: string;
  excerpt: string;
  /** ISO date, used for sorting and for the <time> element. */
  date: string;
  author: string;
  readingTime: number;
}

export const blogPosts: BlogPost[] = [
  {
    slug: "sandboxing-vs-egress-control",
    title: "Sandboxing vs Egress Control: Do You Need Both?",
    subtitle:
      "Modern sandboxes can filter network traffic. Modern proxies can tell workloads apart. So why run both?",
    excerpt:
      "An AI coding agent is untrusted code running next to valuable data. Sandboxing bounds what it can do; egress control bounds who it can talk to. They overlap in the feature matrix and diverge in the failure modes — here is where the line actually falls.",
    date: "2026-11-17",
    author: "Podded",
    readingTime: 9,
  },
];

export function getBlogPost(slug: string): BlogPost | undefined {
  return blogPosts.find((post) => post.slug === slug);
}

export function getAllBlogPosts(): BlogPost[] {
  return [...blogPosts].sort((a, b) => b.date.localeCompare(a.date));
}

/** The date as a reader sees it, e.g. "17 November 2026". Fixed locale so server and client agree. */
export function formatPostDate(date: string): string {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}
