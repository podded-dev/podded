"use client";

import { useEffect, useState } from "react";
import { gateway } from "@/lib/content";
import { Dome, RobotDefs } from "./robot";
import { prefersStill, useInView } from "./use-in-view";

/**
 * The model gateway's spend limit, acted out: each pod of a role spends towards the same limit, and
 * one that reaches it is refused, so its robot sleeps until the limit is raised or the month renews.
 * The visitor sets the limit. It runs while it is on screen, unless paused, and stays still for those
 * who asked for less motion; the limit can be changed either way.
 */

const TICK = 800;
/** How many ticks every pod sleeps before the month renews and the story starts over. */
const NIGHT = 5;
const FULL = Math.max(...gateway.limits);

type Month = { spent: readonly number[]; asleep: number };
const START: Month = { spent: gateway.pods.map((pod) => pod.spent), asleep: 0 };

function next({ spent, asleep }: Month, limit: number): Month {
  if (spent.every((amount) => amount >= limit)) {
    return asleep < NIGHT
      ? { spent, asleep: asleep + 1 }
      : { spent: spent.map(() => 0), asleep: 0 };
  }
  return {
    // A limit set below what a pod already spent stops it there: nothing is given back.
    spent: spent.map((amount, i) =>
      amount >= limit ? amount : Math.min(limit, amount + gateway.pods[i].pace),
    ),
    asleep: 0,
  };
}

export function BudgetScene() {
  const { ref, inView } = useInView<HTMLDivElement>(0.3);
  const [limit, setLimit] = useState<number>(gateway.limit);
  const [month, setMonth] = useState(START);
  const [paused, setPaused] = useState(false);
  const running = inView && !paused;

  useEffect(() => {
    if (!running || prefersStill()) return;
    const timer = setInterval(() => setMonth((now) => next(now, limit)), TICK);
    return () => clearInterval(timer);
  }, [running, limit]);

  return (
    <div ref={ref} className="px-7 pb-7 sm:px-10 sm:pb-8">
      <fieldset className="flex flex-wrap items-center gap-x-5 gap-y-3">
        <legend className="float-left text-[15px] font-medium">{gateway.control}</legend>
        <div className="border-border bg-card flex rounded-xl border p-1">
          {gateway.limits.map((amount) => (
            <label
              key={amount}
              className="has-checked:bg-foreground has-focus-visible:outline-foreground flex h-11 cursor-pointer items-center rounded-lg px-5 font-semibold tabular-nums transition-colors has-checked:text-white has-focus-visible:outline-2 has-focus-visible:outline-offset-2"
            >
              <input
                type="radio"
                name="spend-limit"
                value={amount}
                checked={limit === amount}
                onChange={() => setLimit(amount)}
                className="sr-only"
              />
              ${amount}
            </label>
          ))}
        </div>
      </fieldset>

      <ul className="mt-8 grid grid-cols-3 gap-3 sm:gap-8">
        {gateway.pods.map((pod, i) => {
          const spent = month.spent[i];
          const stopped = spent >= limit;
          return (
            <li key={pod.name} className="min-w-0">
              <svg
                viewBox="60 40 440 530"
                aria-hidden="true"
                data-busy={(running && !stopped) || undefined}
                className={`mx-auto block w-full max-w-72 ${stopped ? "text-[#ff7a6e]" : "text-[#62d99a]"}`}
              >
                <RobotDefs id={`budget-${pod.name}`} />
                <Dome id={`budget-${pod.name}`} name="" mood={stopped ? "asleep" : "calm"} />
              </svg>
              <div className="mt-4 flex flex-wrap items-baseline justify-between gap-x-3">
                <span className="text-lg font-semibold">{pod.name}</span>
                <span className="text-lg font-semibold tabular-nums">${spent.toFixed(2)}</span>
              </div>
              {/* The bar's full length is the highest limit on offer, so the mark moves with the choice */}
              <div aria-hidden="true" className="relative mt-2 h-4">
                <div className="absolute inset-x-0 top-1 h-2 overflow-hidden rounded-full bg-[#dbe2f2]">
                  <div
                    className={`budget-fill h-full origin-left ${stopped ? "bg-[#e0483b]" : "bg-foreground"}`}
                    style={{ transform: `scaleX(${spent / FULL})` }}
                  />
                </div>
                <div
                  className="budget-mark bg-brand absolute inset-y-0 w-1.5 -translate-x-full rounded-full"
                  style={{ left: `${(limit / FULL) * 100}%` }}
                />
              </div>
              <p
                className={`mt-2 min-h-10 text-sm leading-snug sm:min-h-5 ${stopped ? "font-medium text-[#b3261e]" : "text-muted-foreground"}`}
              >
                {stopped ? gateway.stopped : gateway.working}
              </p>
            </li>
          );
        })}
      </ul>

      <div className="text-muted-foreground mt-4 flex items-center justify-between gap-3 text-[13px]">
        <span>{gateway.note}</span>
        <button
          type="button"
          onClick={() => setPaused((was) => !was)}
          className="hover:text-foreground h-11 cursor-pointer px-1.5 text-sm font-medium motion-reduce:hidden"
        >
          {paused ? "Resume" : "Pause"}
        </button>
      </div>
    </div>
  );
}
