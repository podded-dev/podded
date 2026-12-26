import { describe, expect, it } from "vitest";

import { formatUsd, parsePeriod, periodRange, seatCost, summarize, type UsageRow } from "./cost";

const row = (overrides: Partial<UsageRow> = {}): UsageRow => ({
  pod_id: "alice-backend",
  model: "qwen3-coder",
  role: "backend",
  requests: 1,
  input_tokens: 1_000_000,
  output_tokens: 500_000,
  ...overrides,
});

const PRICES = { "qwen3-coder": { input: 1, output: 3 }, "llama-70b": { input: 0.5, output: 0.5 } };

describe("periodRange", () => {
  const now = new Date("2026-11-19T15:00:00Z");

  it("counts the last 7 and 30 days up to and including today", () => {
    expect(periodRange("last-7-days", now)).toEqual({
      from: "2026-11-13",
      to: "2026-11-19",
      days: 7,
      seatMonths: 7 / 30,
    });
    expect(periodRange("last-30-days", now)).toMatchObject({
      from: "2026-10-21",
      to: "2026-11-19",
      days: 30,
      seatMonths: 1,
    });
  });

  it("covers this month so far, worth the share of a seat-month that has passed", () => {
    expect(periodRange("this-month", now)).toEqual({
      from: "2026-11-01",
      to: "2026-11-19",
      days: 19,
      seatMonths: 19 / 30,
    });
  });

  it("covers the whole of last month, one seat-month, whatever its length", () => {
    expect(periodRange("last-month", now)).toEqual({
      from: "2026-10-01",
      to: "2026-10-31",
      days: 31,
      seatMonths: 1,
    });
    expect(periodRange("last-month", new Date("2026-03-02T00:00:00Z"))).toMatchObject({
      from: "2026-02-01",
      to: "2026-02-28",
      days: 28,
    });
  });

  it("goes back across a year", () => {
    expect(periodRange("last-month", new Date("2027-01-05T00:00:00Z"))).toMatchObject({
      from: "2026-12-01",
      to: "2026-12-31",
    });
  });
});

describe("parsePeriod", () => {
  it("reads a known period and falls back to the last 30 days for anything else", () => {
    expect(parsePeriod("last-month")).toBe("last-month");
    expect(parsePeriod("forever")).toBe("last-30-days");
    expect(parsePeriod(undefined)).toBe("last-30-days");
    expect(parsePeriod(["last-month"])).toBe("last-30-days");
  });
});

describe("summarize", () => {
  it("turns tokens into dollars with the price entered for the model", () => {
    const { total } = summarize([row()], PRICES);
    // 1M input at $1 + 0.5M output at $3.
    expect(total).toEqual({
      requests: 1,
      inputTokens: 1_000_000,
      outputTokens: 500_000,
      cost: 2.5,
      unpricedTokens: 0,
    });
  });

  it("groups by role, by pod and by model, biggest first", () => {
    const rows = [
      row(),
      row({
        pod_id: "bob-data",
        role: "data",
        model: "llama-70b",
        input_tokens: 2_000_000,
        output_tokens: 0,
      }),
      row({ pod_id: "carol-backend", requests: 2 }),
    ];
    const summary = summarize(rows, PRICES);
    expect(summary.byRole.map((g) => [g.key, g.requests, g.cost])).toEqual([
      ["backend", 3, 5],
      ["data", 1, 1],
    ]);
    expect(summary.byPod.map((g) => g.key)).toEqual(["alice-backend", "carol-backend", "bob-data"]);
    expect(summary.byModel.map((g) => g.key)).toEqual(["qwen3-coder", "llama-70b"]);
  });

  it("adds the same pod's rows over days", () => {
    const summary = summarize([row(), row({ requests: 4 })], PRICES);
    expect(summary.byPod).toHaveLength(1);
    expect(summary.byPod[0].requests).toBe(5);
  });

  it("says so when a model has no price rather than counting it as free", () => {
    const summary = summarize([row({ model: "mystery" })], PRICES);
    expect(summary.total.cost).toBe(0);
    expect(summary.total.unpricedTokens).toBe(1_500_000);
    expect(summary.unpricedModels).toEqual(["mystery"]);
  });

  it("does not take a model called constructor for a priced one", () => {
    expect(summarize([row({ model: "constructor" })], {}).unpricedModels).toEqual(["constructor"]);
  });

  it("keeps the spending of a pod with no known role under its own heading", () => {
    const summary = summarize([row({ role: null })], PRICES);
    expect(summary.byRole.map((g) => g.label)).toEqual(["No role"]);
  });

  it("is empty with nothing used", () => {
    expect(summarize([], PRICES)).toMatchObject({
      total: { requests: 0, cost: 0 },
      byRole: [],
      unpricedModels: [],
    });
  });
});

describe("seatCost", () => {
  it("is seats times the monthly price for the months covered", () => {
    expect(seatCost(10, 100, 1)).toBe(1000);
    expect(seatCost(10, 100, 0.5)).toBe(500);
    expect(seatCost(0, 100, 1)).toBe(0);
  });
});

describe("formatUsd", () => {
  it("shows cents, and a tenth of a cent when under a dollar", () => {
    expect(formatUsd(1234.5)).toBe("$1,234.50");
    expect(formatUsd(0)).toBe("$0.00");
    expect(formatUsd(0.0423)).toBe("$0.042");
  });
});
