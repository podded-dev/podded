import Link from "next/link";
import { docs, nav } from "@/lib/content";
import { site } from "@/lib/site";
import { Logo } from "./logo";

const LINK = "hover:text-brand-text transition-colors";

/**
 * The site's footer, on the home page and the blog: the mark and what Podded is, then the same
 * links as the header and the legal pages, in columns. On the blog the section links lead back to
 * the home page.
 */
export function SiteFooter({ page = "home" }: { page?: "home" | "blog" }) {
  const sections = nav.map((link) => ({
    label: link.label,
    href: page === "home" ? link.href : `/${link.href}`,
  }));
  const columns = [
    { title: "Product", links: sections },
    {
      title: "Resources",
      links: [
        { label: "Documentation", href: docs.href },
        { label: "Blog", href: "/blog" },
        { label: "Feedback", href: `mailto:${site.contactEmail}` },
      ],
    },
    {
      title: "Legal",
      links: [
        { label: "Legal notice", href: "/legal" },
        { label: "Privacy statement", href: "/privacy" },
      ],
    },
  ];

  return (
    <footer className="border-border border-t">
      <div className="max-w-page mx-auto px-5 pt-14 pb-10">
        <div className="grid gap-10 md:grid-cols-[1.4fr_repeat(3,1fr)]">
          <div>
            <Link href="/" aria-label="Podded home">
              <Logo />
            </Link>
            <p className="text-muted-foreground mt-4 max-w-xs text-sm leading-relaxed">
              {site.tagline}
            </p>
          </div>
          <div className="grid grid-cols-2 gap-8 sm:grid-cols-3 md:contents">
            {columns.map((column) => (
              <nav key={column.title} aria-label={column.title}>
                <h2 className="text-muted-foreground font-mono text-xs tracking-[0.14em] uppercase">
                  {column.title}
                </h2>
                <ul className="mt-4 grid gap-2.5 text-sm">
                  {column.links.map((link) => (
                    <li key={link.label}>
                      {link.href.startsWith("/") && !link.href.startsWith("/#") ? (
                        <Link href={link.href} className={LINK}>
                          {link.label}
                        </Link>
                      ) : (
                        <a href={link.href} className={LINK}>
                          {link.label}
                        </a>
                      )}
                    </li>
                  ))}
                </ul>
              </nav>
            ))}
          </div>
        </div>
        <p className="text-muted-foreground border-border mt-12 border-t pt-6 text-xs">
          &copy; 2026 Podded. The software is provided under the licence in the
          repository&apos;s LICENSE file.
        </p>
      </div>
    </footer>
  );
}
