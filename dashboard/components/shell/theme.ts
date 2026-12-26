export const THEMES = ["light", "dark", "system"] as const;
export type Theme = (typeof THEMES)[number];

export const THEME_STORAGE_KEY = "theme";

export function parseTheme(value: unknown): Theme {
  return value === "light" || value === "dark" || value === "system" ? value : "system";
}

export function resolveTheme(theme: Theme, prefersDark: boolean): "light" | "dark" {
  if (theme === "system") return prefersDark ? "dark" : "light";
  return theme;
}

/**
 * Runs inline, before the page paints, so a dark-mode visitor never sees a flash of light. It
 * cannot import anything: it is a string. Storage can be blocked (private windows), so every read
 * is guarded. Tests run this exact source against fakes.
 */
export const themeInitScript = `(function () {
  var theme = "system";
  try {
    var stored = localStorage.getItem(${JSON.stringify(THEME_STORAGE_KEY)});
    if (stored === "light" || stored === "dark") theme = stored;
  } catch (e) {}
  var dark = theme === "dark" || (theme === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  var root = document.documentElement;
  root.classList.toggle("dark", dark);
  root.style.colorScheme = dark ? "dark" : "light";
})();`;

type ThemeEnvironment = {
  root: {
    classList: { toggle(name: string, force: boolean): unknown };
    style: { colorScheme: string };
  };
  storage: { setItem(key: string, value: string): void; removeItem(key: string): void };
  prefersDark: boolean;
};

/** Switches the page to a theme and remembers the choice (nothing is stored for "system"). */
export function applyTheme(theme: Theme, { root, storage, prefersDark }: ThemeEnvironment): void {
  const resolved = resolveTheme(theme, prefersDark);
  root.classList.toggle("dark", resolved === "dark");
  root.style.colorScheme = resolved;
  try {
    if (theme === "system") storage.removeItem(THEME_STORAGE_KEY);
    else storage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // Storage can be blocked. The theme still applies for this visit.
  }
}

/** The saved choice, or "system" when there is none or storage is blocked. */
export function readStoredTheme(storage: { getItem(key: string): string | null }): Theme {
  try {
    return parseTheme(storage.getItem(THEME_STORAGE_KEY));
  } catch {
    return "system";
  }
}
