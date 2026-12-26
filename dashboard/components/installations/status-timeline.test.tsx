// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { StatusTimeline } from "./status-timeline";

afterEach(cleanup);

describe("StatusTimeline", () => {
  it("lists reports in the order given, with errors", () => {
    render(
      <StatusTimeline
        reports={[
          {
            id: 2,
            reportedAt: "2026-11-06T22:30:00Z",
            appliedVersion: 3,
            state: "error",
            error: { code: "model_download_failed", message: "disk full" },
          },
          {
            id: 1,
            reportedAt: "2026-11-06T22:00:00Z",
            appliedVersion: null,
            state: "ok",
            error: null,
          },
        ]}
      />,
    );
    const items = screen.getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(items[0]?.textContent).toContain("6 Nov 2026, 22:30 UTC");
    expect(items[0]?.textContent).toContain("model_download_failed: disk full");
    expect(items[1]?.textContent).toContain("No version applied");
  });

  it("says so when there are no reports", () => {
    render(<StatusTimeline reports={[]} />);
    expect(screen.getByText("No status reports yet.")).toBeTruthy();
  });
});
