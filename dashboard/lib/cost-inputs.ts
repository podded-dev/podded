import { z } from "zod";

import { aliasSchema } from "@/lib/contracts";

// What only the client knows (#187): how many Claude seats they pay for and at what price, and what
// their provider charges per million tokens for each model. Entered on the cost page, never inferred.

const MAX_USD = 100_000;
const usd = (what: string) =>
  z
    .number(`Enter ${what} as a number.`)
    .min(0, `${what[0].toUpperCase()}${what.slice(1)} cannot be negative.`)
    .max(MAX_USD, `Use at most $${MAX_USD.toLocaleString("en-US")}.`);

export const modelPriceSchema = z.strictObject({
  input: usd("the input price"),
  output: usd("the output price"),
});

export const costInputsSchema = z.strictObject({
  claudeSeats: z
    .number("Enter the number of seats as a whole number.")
    .int("Enter the number of seats as a whole number.")
    .min(0, "The number of seats cannot be negative.")
    .max(100_000, "Use at most 100,000 seats."),
  // Per seat per month. Whole cents: it is a price a client reads off an invoice.
  claudeSeatPriceUsd: usd("the seat price").refine(
    (value) => Math.abs(value * 100 - Math.round(value * 100)) < 1e-6,
    "Use at most two decimals.",
  ),
  modelPrices: z.record(aliasSchema, modelPriceSchema),
});

export type CostInputs = z.infer<typeof costInputsSchema>;

export const NO_COST_INPUTS: CostInputs = {
  claudeSeats: 0,
  claudeSeatPriceUsd: 0,
  modelPrices: {},
};
