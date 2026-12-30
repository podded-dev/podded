"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { docs, github, login, nav, start } from "@/lib/content";
import { Logo } from "./logo";

/**
 * The site's header: a bar that stays at the top and turns to frosted glass once the page scrolls,
 * light over the page and dark while it is over a dark section (one marked `data-header-dark`).
 * On the home page the link of the section being read is lit; on a phone the links fold into a
 * menu. The blog uses it too, with links back to the home page's sections.
 */
// The middle of the bar, from the top of the screen: 12px of margin and half of its 56px.
const BAR_MIDDLE = 40;

// What changes between the light bar and the dark one.
const LIGHT = {
  bar: "text-foreground",
  glass:
    "border-border/80 bg-white/90 shadow-[0_10px_30px_-14px_rgba(17,17,16,0.3)] backdrop-blur-xl",
  link: "hover:bg-muted",
  current: "text-brand-text bg-brand-soft",
  plain: "hover:text-brand-text",
  item: "hover:bg-muted",
  menu: "border-border/80 bg-white/90 shadow-[0_16px_40px_-16px_rgba(17,17,16,0.35)]",
  rule: "border-border",
  login: "border-border bg-card",
};
const DARK: typeof LIGHT = {
  bar: "text-[#f7f5f0]",
  glass:
    "border-white/12 bg-[#1b1b19]/80 shadow-[0_10px_30px_-14px_rgba(0,0,0,0.6)] backdrop-blur-xl",
  link: "hover:text-white hover:bg-white/10",
  current: "text-white bg-white/12",
  plain: "hover:text-white",
  item: "hover:bg-white/10",
  menu: "border-white/12 bg-[#1b1b19]/90 shadow-[0_16px_40px_-16px_rgba(0,0,0,0.6)]",
  rule: "border-white/12",
  login: "border-white/15 bg-white/5",
};

export function SiteHeader({ page = "home" }: { page?: "home" | "blog" }) {
  const home = page === "home";
  const [scrolled, setScrolled] = useState(false);
  // The home page opens on a dark section, so its bar is drawn dark from the first paint.
  const [dark, setDark] = useState(home);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState<string | null>(null);

  useEffect(() => {
    // The bar is over a dark section while that section crosses the bar's middle line.
    const darkSections = [...document.querySelectorAll<HTMLElement>("[data-header-dark]")];
    const onScroll = () => {
      setScrolled(window.scrollY > 8);
      setDark(
        darkSections.some((section) => {
          const box = section.getBoundingClientRect();
          return box.top <= BAR_MIDDLE && box.bottom >= BAR_MIDDLE;
        }),
      );
    };
    const frame = requestAnimationFrame(onScroll);
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    };
  }, []);

  // A section counts as being read while it crosses a band just above the middle of the screen.
  useEffect(() => {
    if (!home) return;
    const sections = nav
      .map((link) => document.getElementById(link.href.slice(1)))
      .filter((el): el is HTMLElement => el !== null);
    const crossing = new Set<string>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) crossing.add(entry.target.id);
          else crossing.delete(entry.target.id);
        }
        const current = sections.filter((s) => crossing.has(s.id)).at(-1);
        setActive(current?.id ?? null);
      },
      { rootMargin: "-40% 0px -55% 0px" },
    );
    sections.forEach((s) => observer.observe(s));
    return () => observer.disconnect();
  }, [home]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  const links = nav.map((link) => ({
    ...link,
    id: link.href.slice(1),
    href: home ? link.href : `/${link.href}`,
  }));
  const glass = scrolled || open;
  const tone = dark ? DARK : LIGHT;

  return (
    <header className="sticky top-0 z-50 px-3 pt-3">
      <div
        className={`max-w-page mx-auto flex h-14 items-center justify-between gap-2 rounded-lg border pr-1.5 pl-3 transition-[color,background-color,border-color,box-shadow] duration-300 sm:gap-3 sm:pr-2 sm:pl-4 ${tone.bar} ${
          glass ? tone.glass : "border-transparent"
        }`}
      >
        <Link href="/" aria-label="Podded home" onClick={() => setOpen(false)}>
          <Logo />
        </Link>

        <nav
          aria-label="Main"
          className="hidden items-center gap-1 text-sm whitespace-nowrap lg:flex"
        >
          {links.map((link) => {
            const current = home && active === link.id;
            return (
              <a
                key={link.id}
                href={link.href}
                aria-current={current ? "location" : undefined}
                className={`rounded-md px-3 py-1.5 transition-colors ${
                  current ? tone.current : tone.link
                }`}
              >
                {link.label}
              </a>
            );
          })}
          <Link
            href="/blog"
            aria-current={page === "blog" ? "page" : undefined}
            className={`rounded-md px-3 py-1.5 transition-colors ${
              page === "blog" ? tone.current : tone.link
            }`}
          >
            Blog
          </Link>
          <a href={docs.href} className={`rounded-md px-3 py-1.5 transition-colors ${tone.link}`}>
            {docs.label}
          </a>
        </nav>

        <div className="flex items-center gap-1.5">
          <a
            href={github.href}
            aria-label="Podded on GitHub"
            className={`hidden size-9 items-center justify-center rounded-md transition-colors sm:inline-flex ${tone.plain}`}
          >
            <GitHubMark />
          </a>
          <a
            href={login.href}
            className={`hidden rounded-md px-3 py-1.5 text-sm font-medium whitespace-nowrap transition-colors sm:inline-flex ${tone.plain}`}
          >
            {login.label}
          </a>
          <a
            href={start.href}
            className="btn-hover bg-brand text-brand-foreground inline-flex h-10 items-center justify-center rounded-md px-3.5 text-sm font-medium whitespace-nowrap sm:px-4"
          >
            {start.label}
          </a>
          <button
            type="button"
            aria-expanded={open}
            aria-controls="site-menu"
            aria-label={open ? "Close the menu" : "Open the menu"}
            onClick={() => setOpen((o) => !o)}
            className={`inline-flex size-10 items-center justify-center rounded-full lg:hidden ${tone.item}`}
          >
            <svg
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth={1.6}
              strokeLinecap="round"
              aria-hidden="true"
              className="size-4"
            >
              <path d={open ? "M4 4l8 8M12 4l-8 8" : "M2.5 4.5h11M2.5 8h11M2.5 11.5h11"} />
            </svg>
          </button>
        </div>
      </div>

      {open ? (
        <div
          id="site-menu"
          className={`absolute inset-x-3 top-full mt-2 rounded-xl border p-2 backdrop-blur-md lg:hidden ${tone.bar} ${tone.menu}`}
        >
          <nav aria-label="Main" className="grid text-[15px]">
            {links.map((link) => (
              <a
                key={link.id}
                href={link.href}
                onClick={() => setOpen(false)}
                className={`rounded-lg px-4 py-3 ${tone.item}`}
              >
                {link.label}
              </a>
            ))}
            <Link
              href="/blog"
              onClick={() => setOpen(false)}
              className={`rounded-lg px-4 py-3 ${tone.item}`}
            >
              Blog
            </Link>
            <a href={docs.href} className={`rounded-lg px-4 py-3 ${tone.item}`}>
              {docs.label}
            </a>
            <a href={github.href} className={`rounded-lg px-4 py-3 ${tone.item}`}>
              {github.label}
            </a>
          </nav>
          <div className={`mt-2 border-t px-2 pt-3 pb-1 ${tone.rule}`}>
            <a
              href={login.href}
              className={`inline-flex h-11 w-full items-center justify-center rounded-full border text-sm font-medium ${tone.login}`}
            >
              {login.label}
            </a>
          </div>
        </div>
      ) : null}
    </header>
  );
}

/** GitHub's own mark, in the bar's colour. */
function GitHubMark() {
  return (
    <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" className="size-5">
      <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8z" />
    </svg>
  );
}
