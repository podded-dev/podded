import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

import { describe, expect, it } from "vitest";

// Server-only code (it holds or uses the service-role key, or reads cookies) must fail the build
// if a client component ever imports it. `import "server-only"` is what makes it fail, so this
// test checks that the marker is there and that no client file reaches for these modules.

const root = join(__dirname, "..", "..");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    if (name === "node_modules" || name.startsWith(".")) return [];
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

function rel(path: string) {
  return relative(root, path);
}

const serverOnlyFiles = [
  ...sourceFiles(join(root, "lib", "server")),
  join(root, "lib", "supabase", "server.ts"),
  join(root, "lib", "supabase", "require-user.ts"),
];

/** Specifiers that a client component must never import. */
const FORBIDDEN_IN_CLIENT = [
  /@\/lib\/server(\/|["'])/,
  /@\/lib\/supabase\/server["']/,
  /@\/lib\/supabase\/require-user["']/,
  /server-only["']/,
  // The same modules reached through a relative path.
  /from\s+["'](?:\.{1,2}\/)+(?:[^"']*\/)?(?:server|admin-client|require-user)(?:\/[^"']*)?["']/,
];

describe("server-only boundary", () => {
  it("covers the files we expect", () => {
    const names = serverOnlyFiles.map(rel);
    expect(names).toContain("lib/server/admin-client.ts");
    expect(names).toContain("lib/server/env.ts");
    expect(names).toContain("lib/supabase/server.ts");
  });

  it.each(serverOnlyFiles.map((file) => [rel(file), file]))(
    '%s starts with import "server-only"',
    (_name, file) => {
      const firstStatement = readFileSync(file, "utf8")
        .split("\n")
        .map((line) => line.trim())
        .find(
          (line) =>
            line !== "" &&
            !line.startsWith("//") &&
            !line.startsWith("/*") &&
            !line.startsWith("*"),
        );
      expect(firstStatement).toBe('import "server-only";');
    },
  );

  it("no client component imports server-only modules", () => {
    const offenders = ["app", "components", "lib"]
      .flatMap((dir) => sourceFiles(join(root, dir)))
      .filter((file) => /^\s*["']use client["']/m.test(readFileSync(file, "utf8")))
      .filter((file) => FORBIDDEN_IN_CLIENT.some((re) => re.test(readFileSync(file, "utf8"))))
      .map(rel);
    expect(offenders).toEqual([]);
  });
});
