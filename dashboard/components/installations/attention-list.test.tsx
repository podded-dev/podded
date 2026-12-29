// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import type { AttentionItem } from "@/lib/installations/attention";

import { AttentionList } from "./attention-list";

afterEach(cleanup);

const FAILED: AttentionItem = {
  kind: "pod-failed",
  text: "The machine reported that the pod bob-web failed: An image could not be pulled.",
  href: "/installations/0b6ac2f4/pods#pod-bob-web",
};
const UPDATE: AttentionItem = {
  kind: "update",
  text: "An update is available: release 1.5.0.",
  href: "/installations/0b6ac2f4#release-heading",
};

describe("AttentionList", () => {
  it("is not there at all when nothing needs attention", () => {
    const { container } = render(<AttentionList items={[]} />);
    expect(container.innerHTML).toBe("");
  });

  it("has one line per problem, each a link to where it is fixed", () => {
    render(<AttentionList items={[FAILED, UPDATE]} />);
    const list = screen.getByRole("region", { name: "Needs your attention" });
    expect(
      within(list)
        .getAllByRole("listitem")
        .map((line) => [line.textContent, within(line).getByRole("link").getAttribute("href")]),
    ).toEqual([
      [FAILED.text, FAILED.href],
      [UPDATE.text, UPDATE.href],
    ]);
  });

  it("shows an update more quietly than a problem", () => {
    render(<AttentionList items={[FAILED, UPDATE]} />);
    const [problem, update] = screen.getAllByRole("listitem");
    expect(problem.getAttribute("data-quiet")).toBeNull();
    expect(update.getAttribute("data-quiet")).toBe("true");
  });
});
