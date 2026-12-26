// What the open model costs against the Claude seats (#187). Pure functions: the page loads rows and
// the client's inputs, these work out the numbers, so every figure on the page can be tested and
// nothing is hidden in a component.
//
// Tokens are measured: they come from the model gateway's own log of requests that really happened.
// Money is not measured here: it is tokens times the price per million tokens the client entered for
// each model, so it is always shown next to the prices that made it. The Claude side is seats times
// the monthly price the client entered, prorated by days: a flat number, never inferred.

export const PERIODS = ["last-7-days", "last-30-days", "this-month", "last-month"] as const;
export type Period = (typeof PERIODS)[number];
export const DEFAULT_PERIOD: Period = "last-30-days";

export function parsePeriod(value: unknown): Period {
  return PERIODS.find((period) => period === value) ?? DEFAULT_PERIOD;
}

const PERIOD_LABELS: Record<Period, string> = {
  "last-7-days": "Last 7 days",
  "last-30-days": "Last 30 days",
  "this-month": "This month",
  "last-month": "Last month",
};
export const periodLabel = (period: Period) => PERIOD_LABELS[period];

/** A period as days (YYYY-MM-DD, UTC, both ends included) and how many months of a seat it is. */
export type PeriodRange = { from: string; to: string; days: number; seatMonths: number };

const DAY_MS = 86_400_000;
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const daysInMonth = (year: number, month: number) =>
  new Date(Date.UTC(year, month + 1, 0)).getUTCDate();

/**
 * The days a period covers, counted in UTC like the days the agent reports. A rolling period ends
 * today and is worth days/30 of a monthly seat; a calendar month is one seat-month, and the current
 * month only the share that has passed.
 */
export function periodRange(period: Period, now: Date): PeriodRange {
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();
  switch (period) {
    case "last-7-days":
    case "last-30-days": {
      const days = period === "last-7-days" ? 7 : 30;
      return {
        from: isoDay(today - (days - 1) * DAY_MS),
        to: isoDay(today),
        days,
        seatMonths: days / 30,
      };
    }
    case "this-month": {
      const days = now.getUTCDate();
      return {
        from: isoDay(Date.UTC(year, month, 1)),
        to: isoDay(today),
        days,
        seatMonths: days / daysInMonth(year, month),
      };
    }
    case "last-month": {
      const days = daysInMonth(year, month - 1);
      return {
        from: isoDay(Date.UTC(year, month - 1, 1)),
        to: isoDay(Date.UTC(year, month, 0)),
        days,
        seatMonths: 1,
      };
    }
  }
}

/** US dollars per million tokens, for one model, as the client's provider charges them. */
export type ModelPrice = { input: number; output: number };
export type ModelPrices = Record<string, ModelPrice>;

/** One row of `gateway_usage`. */
export type UsageRow = {
  pod_id: string;
  model: string;
  role: string | null;
  requests: number;
  input_tokens: number;
  output_tokens: number;
};

export type Totals = {
  requests: number;
  inputTokens: number;
  outputTokens: number;
  /** Dollars for the tokens of models that have a price. */
  cost: number;
  /** Tokens of models with no price entered: counted, but not in `cost`. */
  unpricedTokens: number;
};

export type Group = Totals & { key: string; label: string };

const empty = (): Totals => ({
  requests: 0,
  inputTokens: 0,
  outputTokens: 0,
  cost: 0,
  unpricedTokens: 0,
});

function add(totals: Totals, row: UsageRow, price: ModelPrice | undefined) {
  totals.requests += row.requests;
  totals.inputTokens += row.input_tokens;
  totals.outputTokens += row.output_tokens;
  if (price) {
    totals.cost += (row.input_tokens * price.input + row.output_tokens * price.output) / 1_000_000;
  } else {
    totals.unpricedTokens += row.input_tokens + row.output_tokens;
  }
}

/** Biggest spender first, then by name, so the order is the same every time. */
function sorted(groups: Map<string, Group>): Group[] {
  return [...groups.values()].sort((a, b) => b.cost - a.cost || a.label.localeCompare(b.label));
}

export type Summary = {
  total: Totals;
  byRole: Group[];
  byPod: Group[];
  byModel: Group[];
  /** Models that were used and have no price: their cost is missing from every figure. */
  unpricedModels: string[];
};

/** What a role's spending is called when the agent never knew the pod's role. */
export const NO_ROLE_LABEL = "No role";

export function summarize(rows: UsageRow[], prices: ModelPrices): Summary {
  const total = empty();
  const byRole = new Map<string, Group>();
  const byPod = new Map<string, Group>();
  const byModel = new Map<string, Group>();
  const unpriced = new Set<string>();
  const into = (
    groups: Map<string, Group>,
    key: string,
    label: string,
    row: UsageRow,
    price?: ModelPrice,
  ) => {
    let group = groups.get(key);
    if (!group) groups.set(key, (group = { key, label, ...empty() }));
    add(group, row, price);
  };
  for (const row of rows) {
    const price = Object.hasOwn(prices, row.model) ? prices[row.model] : undefined;
    if (!price) unpriced.add(row.model);
    add(total, row, price);
    into(byRole, row.role ?? "", row.role ?? NO_ROLE_LABEL, row, price);
    into(byPod, row.pod_id, row.pod_id, row, price);
    into(byModel, row.model, row.model, row, price);
  }
  return {
    total,
    byRole: sorted(byRole),
    byPod: sorted(byPod),
    byModel: sorted(byModel),
    unpricedModels: [...unpriced].sort(),
  };
}

/** The Claude seats' cost for a period: seats times the monthly price, for the months it covers. */
export function seatCost(seats: number, monthlyPriceUsd: number, seatMonths: number): number {
  return seats * monthlyPriceUsd * seatMonths;
}

/** Dollars, to the cent, or to the tenth of a cent below a dollar so small costs are not "$0.00". */
export function formatUsd(value: number): string {
  const digits = value > 0 && value < 1 ? 3 : 2;
  return `$${value.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}

export function formatCount(value: number): string {
  return value.toLocaleString("en-US");
}
