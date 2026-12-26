import { describe, expect, it } from "vitest";
import { publishedSections } from "./sections";

describe("published sections", () => {
  it("keeps the navigation order and leaves out sections with no page yet", () => {
    const written = new Set(["reference", "troubleshooting"]);
    expect(publishedSections((slug) => written.has(slug)).map((s) => s.title)).toEqual([
      "Troubleshooting",
      "Reference",
    ]);
  });

  it("lists all five, in OpenShell's order, once each has a page", () => {
    expect(publishedSections(() => true).map((s) => s.title)).toEqual([
      "Get started",
      "How it works",
      "Guides",
      "Troubleshooting",
      "Reference",
    ]);
  });
});
