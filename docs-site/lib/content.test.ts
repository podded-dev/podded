import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { publishedSections } from "./sections";

const docs = join(__dirname, "..", "content", "docs");
const read = (file: string) => readFileSync(join(docs, file), "utf8");
const hasPage = (slug: string) =>
  existsSync(join(docs, `${slug}.mdx`)) || existsSync(join(docs, slug, "index.mdx"));

/** The headings of one level (`##` or `###`) in a page, each with the text under it. */
const headed = (text: string, level: "##" | "###") =>
  text
    .split(new RegExp(`^${level} `, "m"))
    .slice(1)
    .map((chunk) => {
      const [heading, ...body] = chunk.split("\n");
      return { heading, body: body.join("\n") };
    });

describe("navigation", () => {
  it("shows the home page, then every written section in order, and nothing empty", () => {
    const meta = JSON.parse(read("meta.json"));
    expect(meta.pages).toEqual(["index", ...publishedSections(hasPage).map((s) => s.slug)]);
  });

  it("links the home page to every written section, in order, and to nothing else", () => {
    const links = [...read("index.mdx").matchAll(/<Card [^>]*href="\/([^"]+)"/g)].map((m) => m[1]);
    expect(links).toEqual(publishedSections(hasPage).map((s) => s.slug));
  });

  it("has a Troubleshooting page", () => {
    expect(hasPage("troubleshooting")).toBe(true);
  });
});

describe("security model", () => {
  const page = read("how-it-works/security-model.mdx");
  const repo = join(__dirname, "..", "..");
  const repoUrl = "https://github.com/podded-dev/podded/";
  const sections = new Map(headed(page, "##").map((s) => [s.heading, s.body]));

  it("is in How it works, after the overview", () => {
    expect(JSON.parse(read("how-it-works/meta.json")).pages).toEqual([
      "index",
      "security-model",
      "known-limits",
    ]);
  });

  it("covers what the issue asks for, in order", () => {
    expect([...sections.keys()]).toEqual([
      "What Podded assumes",
      "What Podded protects against",
      "What Podded does not protect against",
      "What the dashboard holds",
      "What the agent sends",
      "Reporting a vulnerability",
    ]);
  });

  it("backs every protection, and every gap, with a link to the code or an ADR", () => {
    for (const heading of [
      "What Podded protects against",
      "What Podded does not protect against",
    ]) {
      const entries = headed(sections.get(heading)!, "###");
      expect(entries.length, heading).toBeGreaterThan(0);
      for (const entry of entries) {
        expect(entry.body, entry.heading).toContain(`](${repoUrl}`);
      }
    }
  });

  it("links only to files and folders that exist in the repository", () => {
    const links = [...page.matchAll(/\]\((https:\/\/github\.com\/[^)\s]+)\)/g)].map((m) => m[1]);
    expect(links.length).toBeGreaterThan(0);
    for (const link of links) {
      expect(link.startsWith(repoUrl), link).toBe(true);
      const path = link.slice(repoUrl.length);
      const inRepo = path.match(/^(?:blob|tree)\/main\/([^#]+)(?:#.*)?$/);
      expect(inRepo, link).not.toBeNull();
      expect(existsSync(join(repo, inRepo![1])), link).toBe(true);
    }
  });

  it("tells a reporter where to write, privately", () => {
    expect(sections.get("Reporting a vulnerability")).toContain("hello@podded.dev");
  });
});

describe("troubleshooting", () => {
  const page = read("troubleshooting.mdx");
  // Each entry is a `##` heading (the symptom as the user sees it) and its body.
  const entries = headed(page, "##");

  it("covers every symptom of the issue", () => {
    const symptoms = [
      "Enter the key again",
      "Destination changed: enter the key again",
      "Refused by the provider",
      "Provider unreachable",
      "Set on the machine. Destination changed: set it again there",
      "token_not_found_in_db",
      "gateway_failed",
      "OpenAI sign-in",
      'wire_api = "chat"',
      "429 Too Many Requests",
      "invalid_api_key",
      "third-party data sharing",
      "Invalid model name passed in model=",
      "000",
      "is connected in `/mcp`, with no tools",
      "is not installed",
      "Certificate errors on a bound host",
      "--skip-git-repo-check",
    ];
    for (const symptom of symptoms) {
      expect(
        entries.some((e) => e.heading.includes(symptom)),
        symptom,
      ).toBe(true);
    }
    expect(entries).toHaveLength(symptoms.length);
  });

  it("gives every entry its cause, its fix and how to check, in that order", () => {
    for (const { heading, body } of entries) {
      const at = ["**Cause.**", "**Fix.**", "**Check.**"].map((label) => body.indexOf(label));
      expect(
        at.every((i) => i >= 0),
        heading,
      ).toBe(true);
      expect(
        [...at].sort((a, b) => a - b),
        heading,
      ).toEqual(at);
    }
  });
});
