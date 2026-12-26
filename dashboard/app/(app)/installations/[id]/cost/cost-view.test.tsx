// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { periodRange, summarize, type UsageRow } from "@/lib/cost";
import type { CostInputs } from "@/lib/cost-inputs";

import { CostView } from "./cost-view";

afterEach(cleanup);

const range = periodRange("last-month", new Date("2026-11-19T10:00:00Z"));
const rows: UsageRow[] = [
  {
    pod_id: "alice-backend",
    model: "qwen3-coder",
    role: "backend",
    requests: 40,
    input_tokens: 2_000_000,
    output_tokens: 1_000_000,
  },
  {
    pod_id: "bob-data",
    model: "qwen3-coder",
    role: "data",
    requests: 2,
    input_tokens: 100_000,
    output_tokens: 0,
  },
];
const inputs: CostInputs = {
  claudeSeats: 10,
  claudeSeatPriceUsd: 100,
  modelPrices: { "qwen3-coder": { input: 1, output: 3 } },
};

function view(overrides: { rows?: UsageRow[]; inputs?: CostInputs } = {}) {
  const used = overrides.rows ?? rows;
  const entered = overrides.inputs ?? inputs;
  return render(
    <CostView
      installationId="i-1"
      period="last-month"
      range={range}
      summary={summarize(used, entered.modelPrices)}
      inputs={entered}
    />,
  );
}

describe("CostView", () => {
  it("puts the open model's cost next to the Claude seats' cost", () => {
    view();
    const text = screen.getByRole("region", { name: "Open model against Claude" }).textContent;
    // 2.1M input at $1 and 1M output at $3.
    expect(text).toContain("42 requests on the open model for $5.10");
    expect(text).toContain("Your 10 Claude seats cost $1,000.00");
  });

  it("shows tokens and cost per role, per pod and per model", () => {
    view();
    const byRole = screen.getByRole("region", { name: "By role" });
    expect(
      within(byRole).getByRole("row", { name: /backend 40 2,000,000 1,000,000 \$5.00/ }),
    ).toBeTruthy();
    expect(
      within(screen.getByRole("region", { name: "By pod" })).getByText("bob-data"),
    ).toBeTruthy();
    expect(
      within(screen.getByRole("region", { name: "By model" })).getByText("qwen3-coder"),
    ).toBeTruthy();
  });

  it("shows the prices behind every dollar", () => {
    view();
    const assumptions = screen.getByRole("region", { name: "Price assumptions" });
    expect(within(assumptions).getByRole("row", { name: "qwen3-coder $1.00 $3.00" })).toBeTruthy();
    expect(assumptions.textContent).toContain("10 seats at $100.00 per seat per month");
  });

  it("warns when a model used has no price, instead of showing it as free", () => {
    view({ inputs: { ...inputs, modelPrices: {} } });
    expect(screen.getByRole("alert").textContent).toContain("No price is set for qwen3-coder");
    expect(screen.getByRole("alert").textContent).toContain("3,100,000 tokens");
  });

  it("asks for the seats when none were entered, and does not invent a Claude cost", () => {
    view({ inputs: { ...inputs, claudeSeats: 0, claudeSeatPriceUsd: 0 } });
    expect(screen.getByText(/Enter your Claude seats/)).toBeTruthy();
    expect(screen.queryByText(/Claude seats cost/)).toBeNull();
  });

  it("says so when the open model was not used, with no empty tables", () => {
    view({ rows: [] });
    expect(screen.getByText(/has not used the open model/)).toBeTruthy();
    expect(screen.queryByRole("region", { name: "By role" })).toBeNull();
  });

  it("offers each period as a link and marks the current one", () => {
    view();
    const current = screen.getByRole("link", { name: "Last month" });
    expect(current.getAttribute("aria-current")).toBe("page");
    expect(current.getAttribute("href")).toBe("/installations/i-1/cost?period=last-month");
    expect(
      screen.getByRole("link", { name: "Last 7 days" }).getAttribute("aria-current"),
    ).toBeNull();
  });
});
