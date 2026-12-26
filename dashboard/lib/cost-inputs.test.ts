import { describe, expect, it } from "vitest";

import { costInputsSchema } from "./cost-inputs";

const valid = {
  claudeSeats: 12,
  claudeSeatPriceUsd: 100,
  modelPrices: { "qwen3-coder": { input: 0.5, output: 1.2 } },
};

describe("costInputsSchema", () => {
  it("accepts seats, a monthly price and a price per model", () => {
    expect(costInputsSchema.safeParse(valid).success).toBe(true);
    expect(costInputsSchema.safeParse({ ...valid, modelPrices: {} }).success).toBe(true);
  });

  it.each([
    ["half a seat", { claudeSeats: 1.5 }],
    ["negative seats", { claudeSeats: -1 }],
    ["a negative price", { claudeSeatPriceUsd: -5 }],
    ["a price of a fraction of a cent", { claudeSeatPriceUsd: 99.999 }],
    ["a price that is text", { claudeSeatPriceUsd: "100" }],
    ["a model that is not an alias", { modelPrices: { "Qwen/Qwen3": { input: 1, output: 1 } } }],
    ["a negative token price", { modelPrices: { m: { input: -1, output: 1 } } }],
    ["an extra field on a price", { modelPrices: { m: { input: 1, output: 1, note: "x" } } }],
    ["an unknown field", { extra: 1 }],
  ])("refuses %s", (_name, change) => {
    expect(costInputsSchema.safeParse({ ...valid, ...change }).success).toBe(false);
  });
});
