"use client";

import { useEffect } from "react";

import { applyTheme, readStoredTheme } from "./theme";

/**
 * Keeps the page in step with the operating system while it is open: with the "system" theme
 * chosen (nothing stored), switching the OS between light and dark switches the page too.
 */
export function ThemeSync() {
  useEffect(() => {
    const query = window.matchMedia("(prefers-color-scheme: dark)");
    function follow() {
      if (readStoredTheme(window.localStorage) !== "system") return;
      applyTheme("system", {
        root: document.documentElement,
        storage: window.localStorage,
        prefersDark: query.matches,
      });
    }
    query.addEventListener("change", follow);
    return () => query.removeEventListener("change", follow);
  }, []);

  return null;
}
