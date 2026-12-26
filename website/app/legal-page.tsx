import Link from "next/link";
import type { ReactNode } from "react";
import { Logo } from "./logo";

/** Shell shared by the privacy statement and the legal notice. */
export function LegalPage({
  title,
  updated,
  children,
}: {
  title: string;
  updated?: string;
  children: ReactNode;
}) {
  return (
    <>
      <a
        href="#main"
        className="focus:bg-card sr-only focus:not-sr-only focus:absolute focus:top-4 focus:left-4 focus:rounded-md focus:px-3 focus:py-2"
      >
        Skip to content
      </a>
      <header className="mx-auto flex max-w-3xl items-center justify-between px-5 py-5">
        <Link href="/" aria-label="Podded, home">
          <Logo />
        </Link>
      </header>
      <main id="main" className="mx-auto max-w-3xl px-5 pt-8 pb-20">
        <h1 className="text-3xl font-semibold tracking-tight text-balance sm:text-4xl">{title}</h1>
        {updated ? (
          <p className="text-muted-foreground mt-3 text-sm">Last updated: {updated}</p>
        ) : null}
        <div className="mt-10 space-y-10 leading-relaxed">{children}</div>
      </main>
      <footer className="text-muted-foreground mx-auto max-w-3xl px-5 py-10 text-sm">
        <ul className="flex flex-wrap gap-x-6 gap-y-2">
          <li>
            <Link href="/" className="hover:text-brand-text underline">
              Home
            </Link>
          </li>
          <li>
            <a href="/legal" className="hover:text-brand-text underline">
              Legal notice
            </a>
          </li>
          <li>
            <a href="/privacy" className="hover:text-brand-text underline">
              Privacy statement
            </a>
          </li>
        </ul>
      </footer>
    </>
  );
}

export function LegalSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-labelledby={`${title.replace(/\W+/g, "-").toLowerCase()}-title`}>
      <h2
        id={`${title.replace(/\W+/g, "-").toLowerCase()}-title`}
        className="text-xl font-semibold tracking-tight"
      >
        {title}
      </h2>
      <div className="text-muted-foreground [&_strong]:text-foreground mt-3 space-y-3 [&_ul]:list-disc [&_ul]:space-y-1 [&_ul]:pl-5">
        {children}
      </div>
    </section>
  );
}
