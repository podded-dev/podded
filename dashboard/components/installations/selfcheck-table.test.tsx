// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { SelfcheckTable } from "./selfcheck-table";

afterEach(cleanup);

const base = {
  passed: 1,
  failed: 1,
  skipped: 1,
  lockdown_enabled: true,
  checks: [
    { name: "a", result: "pass" as const },
    { name: "b", result: "fail" as const },
    { name: "c", result: "skip" as const },
  ],
};

describe("SelfcheckTable", () => {
  it("shows each check with a word for its result", () => {
    render(<SelfcheckTable selfcheck={base} />);
    expect(screen.getByText("Pass")).toBeTruthy();
    expect(screen.getByText("Fail")).toBeTruthy();
    expect(screen.getByText("Skip")).toBeTruthy();
    expect(screen.getByText("1 passed, 1 failed, 1 skipped")).toBeTruthy();
  });

  it("is labelled as reported by the agent and never claims verification", () => {
    const { container } = render(<SelfcheckTable selfcheck={base} />);
    expect(screen.getByText(/Reported by the agent/)).toBeTruthy();
    expect(container.textContent).not.toMatch(/guarantee|is verified|are verified/i);
  });

  it("shows the banner only when the lockdown is reported off", () => {
    const { rerender } = render(<SelfcheckTable selfcheck={base} />);
    expect(screen.queryByTestId("lockdown-banner")).toBeNull();
    rerender(<SelfcheckTable selfcheck={{ ...base, lockdown_enabled: false }} />);
    const banner = screen.getByTestId("lockdown-banner");
    expect(banner.textContent).toContain("Network lockdown is OFF");
    expect(banner.textContent).toContain("reported by the agent");
  });

  it("says so when there is no self-check", () => {
    render(<SelfcheckTable selfcheck={null} />);
    expect(screen.getByText("No self-check reported yet.")).toBeTruthy();
    expect(screen.queryByTestId("lockdown-banner")).toBeNull();
  });
});
