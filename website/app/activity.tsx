"use client";

import { useEffect, useState } from "react";
import { activity } from "@/lib/content";
import { Dome, RobotDefs } from "./robot";
import { prefersStill, useInView } from "./use-in-view";

/**
 * What an admin sees, and what they do not: beside each other, an agent at work whose actions are
 * counted but never shown, and the machine's log taking one line per connection. Both run on one
 * clock, which stops while they are off screen, when the visitor pauses it, and for good when they
 * asked for less motion.
 */

const ROWS = 6;
const FIRST = ROWS; // Enough lines are already there when the scene starts.

/** The time on a line of the log, a few seconds after the line before it. */
function timeOf(line: number) {
  const at = 10 * 3600 + 41 * 60 + 12 + line * 7 + (line % 3) * 2;
  return [at / 3600, (at / 60) % 60, at % 60]
    .map((part) => String(Math.floor(part)).padStart(2, "0"))
    .join(":");
}

export function Activity() {
  const { ref, inView } = useInView<HTMLDivElement>(0.2);
  const [line, setLine] = useState(FIRST);
  const [paused, setPaused] = useState(false);
  const running = inView && !paused;

  useEffect(() => {
    if (!running || prefersStill()) return;
    const timer = setInterval(() => setLine((n) => n + 1), 1900);
    return () => clearInterval(timer);
  }, [running]);

  return (
    <div ref={ref} className="grid gap-5 lg:col-span-2 lg:grid-cols-2">
      <div className="reveal border-border bg-card flex min-w-0 flex-col overflow-hidden rounded-3xl border">
        <div className="p-7 pb-0 sm:p-10 sm:pb-0">
          <h3 className="text-2xl font-semibold tracking-tight text-balance">
            {activity.work.title}
          </h3>
          <p className="text-muted-foreground mt-2 text-base leading-relaxed">
            {activity.work.text}
          </p>
        </div>
        <div className="mt-auto grid grid-cols-[5fr_6fr] items-end gap-5 px-7 pt-8 sm:gap-8 sm:px-10">
          <svg
            viewBox="80 40 400 415"
            aria-hidden="true"
            data-busy={running || undefined}
            className="block w-full text-[#62d99a]"
          >
            <RobotDefs id="work" />
            <Dome id="work" name="" />
          </svg>
          <div className="min-w-0 pb-7 sm:pb-10">
            <p className="text-5xl font-semibold tracking-[-0.03em] tabular-nums sm:text-6xl">
              {activity.work.actions + line - FIRST}
            </p>
            <p className="text-muted-foreground mt-1 text-[15px]">{activity.work.counted}</p>
            <div aria-hidden="true" className="mt-5 grid gap-2">
              {/* What the agent did, blacked out: a new line for each action */}
              {[0, 1, 2].map((i) => {
                const action = line - i;
                return (
                  <span key={action} className="redacted flex h-3.5 gap-1.5">
                    <span
                      className="rounded-[3px] bg-[#0b1020]"
                      style={{ width: `${18 + ((action * 7) % 4) * 6}%` }}
                    />
                    <span
                      className="rounded-[3px] bg-[#0b1020]"
                      style={{ width: `${28 + ((action * 5) % 3) * 12}%` }}
                    />
                  </span>
                );
              })}
            </div>
            <p className="mt-3 text-[15px] font-medium">{activity.work.hidden}</p>
          </div>
        </div>
      </div>

      <div className="reveal flex min-w-0 flex-col overflow-hidden rounded-3xl bg-[#0b1020] p-7 text-[#edf0fa] sm:p-10">
        <h3 className="text-2xl font-semibold tracking-tight text-balance">{activity.log.title}</h3>
        <p className="mt-2 text-base leading-relaxed text-[#9aa3c2]">{activity.log.text}</p>
        <ol className="mt-7 overflow-hidden" style={{ height: `${ROWS * 3}rem` }}>
          {Array.from({ length: ROWS + 1 }, (_, i) => {
            const n = line - i;
            const event = activity.log.events[n % activity.log.events.length];
            const refused = "refused" in event;
            return (
              <li
                key={n}
                className="feed-row flex h-12 items-center gap-3 border-t border-white/12 text-sm"
              >
                <span className="font-mono text-[13px] text-[#9aa3c2] max-sm:hidden">
                  {timeOf(n)}
                </span>
                <span className="w-9 flex-none font-medium">{event.pod}</span>
                <span className="min-w-0 flex-1 truncate font-mono text-[13px]">{event.to}</span>
                <span
                  className={`flex-none font-medium ${refused ? "text-[#ff7a6e]" : "text-[#62d99a]"}`}
                >
                  {refused ? "refused" : "allowed"}
                </span>
              </li>
            );
          })}
        </ol>
        <div className="mt-3 flex items-center justify-between gap-3 text-[13px] text-[#9aa3c2]">
          <span>{activity.note}</span>
          <button
            type="button"
            onClick={() => setPaused((was) => !was)}
            className="h-11 cursor-pointer px-1.5 text-sm font-medium hover:text-white motion-reduce:hidden"
          >
            {paused ? "Resume" : "Pause"}
          </button>
        </div>
      </div>
    </div>
  );
}
