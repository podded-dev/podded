import Link from "next/link";

import type { CostInputs } from "@/lib/cost-inputs";
import {
  formatCount,
  formatUsd,
  type Group,
  PERIODS,
  type Period,
  type PeriodRange,
  periodLabel,
  seatCost,
  type Summary,
} from "@/lib/cost";
import { cn } from "@/lib/utils";

/**
 * What the open model cost, set against the Claude seats (#187). Everything on it is a count the
 * gateway measured, a price the client entered, or arithmetic on the two: no prompt and no completion
 * ever reaches the dashboard, so none can be shown. The prices behind every dollar are on the page.
 */
export function CostView({
  installationId,
  period,
  range,
  summary,
  inputs,
}: {
  installationId: string;
  period: Period;
  range: PeriodRange;
  summary: Summary;
  inputs: CostInputs;
}) {
  const open = summary.total.cost;
  const claude = seatCost(inputs.claudeSeats, inputs.claudeSeatPriceUsd, range.seatMonths);
  const seatsEntered = inputs.claudeSeats > 0 && inputs.claudeSeatPriceUsd > 0;
  const used = summary.total.requests > 0;
  return (
    <div className="max-w-3xl space-y-8">
      <nav aria-label="Period" className="flex flex-wrap gap-2">
        {PERIODS.map((candidate) => (
          <Link
            key={candidate}
            href={`/installations/${installationId}/cost?period=${candidate}`}
            aria-current={candidate === period ? "page" : undefined}
            className={cn(
              "rounded-md border px-3 py-1.5 text-sm",
              candidate === period
                ? "bg-muted font-medium"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {periodLabel(candidate)}
          </Link>
        ))}
      </nav>

      <section aria-labelledby="comparison-heading" className="space-y-3 rounded-lg border p-4">
        <h2 id="comparison-heading" className="sr-only">
          Open model against Claude
        </h2>
        <p className="text-lg">
          {used ? (
            <>
              Your team made <strong>{formatCount(summary.total.requests)}</strong> requests on the
              open model for <strong>{formatUsd(open)}</strong>
            </>
          ) : (
            <>Your team has not used the open model</>
          )}{" "}
          ({periodLabel(period).toLowerCase()}, {range.from} to {range.to}).
        </p>
        <p className="text-lg">
          {seatsEntered ? (
            <>
              Your {inputs.claudeSeats} Claude seats cost <strong>{formatUsd(claude)}</strong> over
              the same days.
            </>
          ) : (
            <span className="text-muted-foreground">
              Enter your Claude seats and their price below to see them here.
            </span>
          )}
        </p>
        <p className="text-muted-foreground text-sm">
          These are two different things, not a saving: the work done on the open model is real
          traffic, and the seats cover everything else Claude does for your team.
        </p>
        {summary.unpricedModels.length > 0 ? (
          <p role="alert" className="text-destructive text-sm">
            No price is set for {summary.unpricedModels.join(", ")}, so the cost above leaves out{" "}
            {formatCount(summary.total.unpricedTokens)} tokens. Enter a price below.
          </p>
        ) : null}
      </section>

      {used ? (
        <>
          <GroupTable title="By role" first="Role" groups={summary.byRole} />
          <GroupTable title="By pod" first="Pod" groups={summary.byPod} />
          <GroupTable title="By model" first="Model" groups={summary.byModel} />
        </>
      ) : (
        <p className="text-muted-foreground text-sm">
          Nothing to show for these days. Usage appears here once pods have used the model gateway
          and the machine has reported it.
        </p>
      )}

      <section aria-labelledby="assumptions-heading" className="space-y-2">
        <h2 id="assumptions-heading" className="text-lg font-semibold tracking-tight">
          Price assumptions
        </h2>
        <ul className="text-muted-foreground list-disc space-y-1 pl-5 text-sm">
          <li>
            Open model: tokens measured by your gateway, times the price per million tokens below.
            Cost is worked out when this page is shown, so a corrected price corrects every day.
          </li>
          <li>
            Claude: {inputs.claudeSeats} seats at {formatUsd(inputs.claudeSeatPriceUsd)} per seat
            per month, counted for {range.days} days as {formatMonths(range.seatMonths)} month(s).
          </li>
          <li>
            Days are counted in UTC. Only counts, model names and costs are stored, never prompts or
            completions.
          </li>
        </ul>
        {Object.keys(inputs.modelPrices).length > 0 ? (
          <table className="w-full max-w-md text-sm">
            <caption className="sr-only">Prices per million tokens</caption>
            <thead>
              <tr className="text-muted-foreground text-left">
                <th className="py-1 font-medium">Model</th>
                <th className="py-1 text-right font-medium">Input</th>
                <th className="py-1 text-right font-medium">Output</th>
              </tr>
            </thead>
            <tbody>
              {Object.entries(inputs.modelPrices).map(([model, price]) => (
                <tr key={model} className="border-t">
                  <th scope="row" className="py-1 text-left font-normal">
                    {model}
                  </th>
                  <td className="py-1 text-right">{formatUsd(price.input)}</td>
                  <td className="py-1 text-right">{formatUsd(price.output)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
      </section>
    </div>
  );
}

const formatMonths = (months: number) => String(Math.round(months * 100) / 100);

function GroupTable({ title, first, groups }: { title: string; first: string; groups: Group[] }) {
  const id = `group-${first.toLowerCase()}`;
  return (
    <section aria-labelledby={id} className="space-y-2">
      <h2 id={id} className="text-lg font-semibold tracking-tight">
        {title}
      </h2>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-muted-foreground text-left">
              <th className="py-1 font-medium">{first}</th>
              <th className="py-1 text-right font-medium">Requests</th>
              <th className="py-1 text-right font-medium">Input tokens</th>
              <th className="py-1 text-right font-medium">Output tokens</th>
              <th className="py-1 text-right font-medium">Cost</th>
            </tr>
          </thead>
          <tbody>
            {groups.map((group) => (
              <tr key={group.key} className="border-t">
                <th scope="row" className="py-1 text-left font-normal">
                  {group.label}
                </th>
                <td className="py-1 text-right">{formatCount(group.requests)}</td>
                <td className="py-1 text-right">{formatCount(group.inputTokens)}</td>
                <td className="py-1 text-right">{formatCount(group.outputTokens)}</td>
                <td className="py-1 text-right">{formatUsd(group.cost)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
