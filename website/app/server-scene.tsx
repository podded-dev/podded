"use client";

import { useState } from "react";
import { server } from "@/lib/content";

/**
 * The machine, opened up: each part Podded runs on it is a unit in one chassis, and picking one says
 * what it does, what it holds and what it can reach. A reference to click through, not a story: the
 * only motion is the agent's report going out, and the lamps.
 */

type Part = (typeof server.parts)[number];
type Name = Part["name"];

/** The facts about a part. Beside the chassis on a wide screen, under the unit on a narrow one. */
function Facts({ part }: { part: Part }) {
  return (
    <dl className="grid gap-5">
      {(["does", "holds", "reaches"] as const).map((fact) => (
        <div key={fact}>
          <dt className="text-sm font-medium text-[#9aa3c2]">{server.facts[fact]}</dt>
          <dd className="mt-1 text-base leading-relaxed text-[#f3f5fc]">{part[fact]}</dd>
        </div>
      ))}
    </dl>
  );
}

export function ServerScene() {
  const [name, setName] = useState<Name>(server.parts[0].name);
  const selected = server.parts.find((part) => part.name === name) ?? server.parts[0];

  const unit = (part: Part, wide?: boolean) => {
    const on = part.name === name;
    return (
      <li key={part.name} className={`min-w-0 ${wide ? "col-span-2 sm:col-span-3" : "contents"}`}>
        <button
          type="button"
          aria-pressed={on}
          onClick={() => setName(part.name)}
          className={`flex w-full min-w-0 cursor-pointer flex-col justify-between gap-3 rounded-xl border p-4 text-left transition-colors ${
            wide ? "sm:flex-row sm:items-center" : "min-h-28"
          } ${on ? "border-brand bg-[#1d2850]" : "border-[#2c3658] bg-[#121a33] hover:border-[#8fa0d6]"}`}
        >
          <span className="flex min-w-0 items-center gap-3">
            <span
              aria-hidden="true"
              className={`size-2.5 flex-none rounded-full ${on ? "bg-brand" : "bg-[#62d99a]"}`}
            />
            <span className="text-base font-semibold text-[#f3f5fc] sm:text-lg">{part.name}</span>
          </span>
          <span className="text-sm leading-snug text-[#9aa3c2]">{part.short}</span>
        </button>
        {on ? (
          <div className="col-span-2 rounded-xl bg-[#1d2850] p-5 max-lg:mt-2 sm:col-span-3 lg:hidden">
            <Facts part={part} />
          </div>
        ) : null}
      </li>
    );
  };

  const [agent, pods, ...ways] = server.parts;

  return (
    <div className="grid items-stretch gap-6 lg:grid-cols-[1fr_22rem] lg:gap-8">
      <div className="min-w-0">
        {/* The dashboard, outside: the agent calls it, never the other way round */}
        <div className="flex flex-col items-center">
          <p className="border-border bg-card rounded-xl border px-5 py-2.5 text-center font-semibold">
            {server.dashboard}
          </p>
          <div aria-hidden="true" className="report relative h-14 w-0.5 bg-[#b9c4df]">
            <span className="absolute -top-px left-1/2 size-2.5 -translate-x-1/2 rotate-45 border-t-2 border-l-2 border-[#8492b8]" />
            <span className="report-sent bg-brand absolute bottom-0 left-1/2 size-3 rounded-full" />
          </div>
        </div>

        {/* The chassis: a metal frame, its units, and what they stand on */}
        <div className="rounded-3xl bg-linear-to-b from-[#dfe5f5] via-[#a9b5d6] to-[#7f8db8] p-2.5 shadow-[0_36px_60px_-36px_rgba(11,16,32,0.6)] sm:p-3.5">
          <div className="rounded-2xl bg-[#0b1020] p-3 sm:p-5">
            <p className="px-1 pb-3 text-sm font-medium text-[#9aa3c2]">{server.machine}</p>
            <ul className="grid grid-flow-dense grid-cols-2 gap-2.5 sm:grid-cols-3 sm:gap-3">
              {unit(agent, true)}
              {unit(pods, true)}
              {ways.map((part) => unit(part))}
            </ul>
          </div>
          <div className="grid grid-cols-2 gap-2.5 pt-2.5 text-center text-sm font-semibold text-[#0b1020] sm:gap-3.5 sm:pt-3.5">
            {server.base.map((layer) => (
              <p key={layer} className="rounded-lg bg-white/45 px-3 py-2.5">
                {layer}
              </p>
            ))}
          </div>
        </div>
      </div>

      <div
        aria-live="polite"
        className="mt-[6.4rem] min-w-0 rounded-3xl bg-[#0b1020] p-8 max-lg:hidden"
      >
        <h3 className="mb-6 text-2xl font-semibold tracking-tight text-[#f3f5fc]">
          {selected.name}
        </h3>
        <Facts part={selected} />
      </div>
    </div>
  );
}
