"use client";

import { usePathname } from "next/navigation";
import { useEffect } from "react";

/**
 * Scrolls to the section the address names once the page has it. Every page streams its content in
 * after a skeleton, and both the browser and Next.js give up on a section that is not there yet.
 */
export function ScrollToSection() {
  const pathname = usePathname();
  useEffect(() => {
    const id = window.location.hash.slice(1);
    const main = document.getElementById("main-content");
    if (!id || !main) return;

    // Only inside the page: content still being streamed waits, hidden, outside it.
    const scroll = () => {
      const section = document.getElementById(id);
      if (!section || !main.contains(section)) return false;
      section.scrollIntoView();
      return true;
    };
    if (scroll()) return;
    const observer = new MutationObserver(() => {
      if (scroll()) observer.disconnect();
    });
    observer.observe(main, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [pathname]);
  return null;
}
