// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { CardSkeleton, ContentSkeleton, PageSkeleton, ShellSkeleton } from "./page-skeleton";

afterEach(cleanup);

describe("loading skeletons", () => {
  it.each([
    ["ContentSkeleton", <ContentSkeleton key="c" />],
    ["PageSkeleton", <PageSkeleton key="p" />],
    ["CardSkeleton", <CardSkeleton key="k" />],
    ["ShellSkeleton", <ShellSkeleton key="s" />],
  ])("%s says once that the page is loading", (_name, skeleton) => {
    render(skeleton);
    expect(screen.getAllByRole("status")).toHaveLength(1);
    expect(screen.getByRole("status").textContent).toBe("Loading…");
  });

  it("keeps the frame's places while the session loads: a sidebar, a header and the page", () => {
    const { container } = render(<ShellSkeleton />);
    expect(container.querySelector("aside")).toBeTruthy();
    expect(screen.getByRole("main")).toBeTruthy();
    // The same grid as the real frame, so nothing moves when it arrives.
    expect(container.firstElementChild!.className).toContain("md:grid-cols-[15rem_minmax(0,1fr)]");
  });
});
