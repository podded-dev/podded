import { describe, expect, it } from "vitest";

import {
  THEME_STORAGE_KEY,
  applyTheme,
  parseTheme,
  readStoredTheme,
  resolveTheme,
  themeInitScript,
} from "./theme";

describe("parseTheme", () => {
  it.each(["light", "dark", "system"] as const)("keeps %s", (theme) => {
    expect(parseTheme(theme)).toBe(theme);
  });

  it.each([null, undefined, "", "blue", "DARK", 1, {}, ["dark"]])(
    "falls back to system for %j",
    (value) => {
      expect(parseTheme(value)).toBe("system");
    },
  );
});

describe("resolveTheme", () => {
  it("follows the operating system for system", () => {
    expect(resolveTheme("system", true)).toBe("dark");
    expect(resolveTheme("system", false)).toBe("light");
  });

  it("ignores the operating system for an explicit choice", () => {
    expect(resolveTheme("light", true)).toBe("light");
    expect(resolveTheme("dark", false)).toBe("dark");
  });
});

// The inline script runs before the page paints, so it cannot import anything. Run its source here
// against fakes to check what it does to <html>.
function run(stored: string | null, prefersDark: boolean, storageThrows = false) {
  const classes = new Set<string>();
  const root = {
    classList: {
      toggle: (name: string, on: boolean) => (on ? classes.add(name) : classes.delete(name)),
    },
    style: {} as Record<string, string>,
  };
  const localStorage = {
    getItem: (key: string) => {
      if (storageThrows) throw new Error("blocked");
      return key === THEME_STORAGE_KEY ? stored : null;
    },
  };
  const matchMedia = () => ({ matches: prefersDark });
  new Function("document", "localStorage", "window", themeInitScript)(
    { documentElement: root },
    localStorage,
    { matchMedia },
  );
  return { dark: classes.has("dark"), colorScheme: root.style.colorScheme };
}

describe("themeInitScript", () => {
  it("applies the dark class for a stored dark theme", () => {
    expect(run("dark", false)).toEqual({ dark: true, colorScheme: "dark" });
  });

  it("removes it for a stored light theme even if the system prefers dark", () => {
    expect(run("light", true)).toEqual({ dark: false, colorScheme: "light" });
  });

  it("follows the system when nothing is stored", () => {
    expect(run(null, true).dark).toBe(true);
    expect(run(null, false).dark).toBe(false);
  });

  it("treats junk in storage as system", () => {
    expect(run("purple", true).dark).toBe(true);
  });

  it("does not break when storage is blocked (private windows)", () => {
    expect(run(null, true, true).dark).toBe(true);
  });
});

describe("applyTheme", () => {
  function environment(prefersDark: boolean, storageThrows = false) {
    const classes = new Set<string>();
    const stored = new Map<string, string>();
    return {
      classes,
      stored,
      env: {
        root: {
          classList: {
            toggle: (n: string, on: boolean) => (on ? classes.add(n) : classes.delete(n)),
          },
          style: { colorScheme: "" },
        },
        storage: {
          setItem: (k: string, v: string) => {
            if (storageThrows) throw new Error("blocked");
            stored.set(k, v);
          },
          removeItem: (k: string) => {
            if (storageThrows) throw new Error("blocked");
            stored.delete(k);
          },
        },
        prefersDark,
      },
    };
  }

  it("applies and remembers an explicit choice", () => {
    const { env, classes, stored } = environment(false);
    applyTheme("dark", env);
    expect(classes.has("dark")).toBe(true);
    expect(env.root.style.colorScheme).toBe("dark");
    expect(stored.get(THEME_STORAGE_KEY)).toBe("dark");
  });

  it("forgets the choice for system and follows the operating system", () => {
    const { env, classes, stored } = environment(true);
    stored.set(THEME_STORAGE_KEY, "light");
    applyTheme("system", env);
    expect(classes.has("dark")).toBe(true);
    expect(stored.has(THEME_STORAGE_KEY)).toBe(false);
  });

  it("still applies the theme when storage is blocked", () => {
    const { env, classes } = environment(false, true);
    expect(() => applyTheme("dark", env)).not.toThrow();
    expect(classes.has("dark")).toBe(true);
  });
});

describe("readStoredTheme", () => {
  it("returns the saved theme", () => {
    expect(readStoredTheme({ getItem: () => "dark" })).toBe("dark");
  });

  it("returns system when nothing valid is saved or storage is blocked", () => {
    expect(readStoredTheme({ getItem: () => null })).toBe("system");
    expect(readStoredTheme({ getItem: () => "purple" })).toBe("system");
    expect(
      readStoredTheme({
        getItem: () => {
          throw new Error("blocked");
        },
      }),
    ).toBe("system");
  });
});
