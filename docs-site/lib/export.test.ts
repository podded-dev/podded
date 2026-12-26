import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// What `npm run build` wrote. CI builds first; locally, run `npm run build` to include these tests.
const out = join(__dirname, "..", "out");
const read = (file: string) => readFileSync(join(out, file), "utf8");

describe.skipIf(!existsSync(out))("the static export", () => {
  it("has the home page, linking to Troubleshooting", () => {
    expect(read("index.html")).toContain('href="/troubleshooting"');
  });

  it("has the Troubleshooting page", () => {
    expect(read("troubleshooting.html")).toContain("token_not_found_in_db");
  });

  it("has the Security model page", () => {
    expect(read("how-it-works/security-model.html")).toContain(
      "What Podded does not protect against",
    );
  });

  it("lists every page in llms.txt, each with its Markdown version", () => {
    const llms = read("llms.txt");
    for (const md of [
      "/llms.mdx/index.md",
      "/llms.mdx/troubleshooting.md",
      "/llms.mdx/how-it-works/security-model.md",
    ]) {
      expect(llms).toContain(`(${md})`);
      expect(existsSync(join(out, md))).toBe(true);
    }
    expect(read("llms.mdx/troubleshooting.md")).toContain(
      "## `gateway_failed` right after saving a key",
    );
  });

  it("ships the search index, built from the pages", () => {
    const index = JSON.parse(read("api/search"));
    expect(JSON.stringify(index)).toContain("third-party data sharing");
  });
});
