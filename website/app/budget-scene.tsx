"use client";

import { useEffect, useState } from "react";
import { gateway } from "@/lib/content";
import { prefersStill, useInView } from "./use-in-view";

/**
 * The model gateway's spend limit, acted out: each pod of a role spends towards the same limit, and
 * one that reaches it is refused until the limit is raised or the month renews.
 * The visitor sets the limit. It runs while it is on screen, unless paused, and stays still for those
 * who asked for less motion; the limit can be changed either way.
 */

const TICK = 800;
/** How many ticks every pod stays stopped before the month renews and the story starts over. */
const PAUSE_BEFORE_RENEWAL = 5;
const FULL = Math.max(...gateway.limits);
/** A half circle, from left to right over the top. */
const DIAL = "M14 100a86 86 0 0 1 172 0";

type Month = { spent: readonly number[]; stopped: number };
const START: Month = { spent: gateway.pods.map((pod) => pod.spent), stopped: 0 };

function next({ spent, stopped }: Month, limit: number): Month {
  if (spent.every((amount) => amount >= limit)) {
    return stopped < PAUSE_BEFORE_RENEWAL
      ? { spent, stopped: stopped + 1 }
      : { spent: spent.map(() => 0), stopped: 0 };
  }
  return {
    // A limit set below what a pod already spent stops it there: nothing is given back.
    spent: spent.map((amount, i) =>
      amount >= limit ? amount : Math.min(limit, amount + gateway.pods[i].pace),
    ),
    stopped: 0,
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

      <ul className="mt-8 grid gap-4 sm:grid-cols-3 sm:gap-6">
        {gateway.pods.map((pod, i) => {
          const spent = month.spent[i];
          const over = spent >= limit;
          return (
            <li
              key={pod.name}
              className="bg-card border-border flex min-w-0 items-center gap-5 rounded-2xl border p-5 sm:flex-col sm:gap-0 sm:p-6"
            >
              {/* The dial's full sweep is the highest limit on offer, so its mark moves with the choice */}
              <svg viewBox="0 0 200 112" aria-hidden="true" className="w-32 flex-none sm:w-full">
                <g fill="none" strokeWidth="18" strokeLinecap="round">
                  <path d={DIAL} stroke="#dbe2f2" />
                  <path
                    d={DIAL}
                    pathLength="100"
                    strokeDasharray="100 200"
                    strokeDashoffset={100 - (spent / FULL) * 100}
                    className="budget-fill"
                    stroke={over ? "#e0483b" : "#0b1020"}
                    opacity={spent > 0 ? 1 : 0}
                  />
                </g>
                <g
                  className="budget-mark"
                  style={{ transform: `rotate(${(limit / FULL) * 180 - 90}deg)` }}
                >
                  <path d="M100 6v30" stroke="#ffc24b" strokeWidth="8" strokeLinecap="round" />
                </g>
              </svg>
              <div className="min-w-0 sm:-mt-6 sm:text-center">
                <p className="text-3xl font-semibold tracking-[-0.03em] tabular-nums sm:text-4xl">
                  ${spent.toFixed(2)}
                </p>
                <p className="mt-1 text-lg font-medium">{pod.name}</p>
                <p
                  className={`text-[15px] ${over ? "font-medium text-[#b3261e]" : "text-muted-foreground"}`}
                >
                  {over ? gateway.stopped : gateway.working}
                </p>
              </div>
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
