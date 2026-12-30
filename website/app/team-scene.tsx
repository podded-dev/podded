"use client";

import { useEffect, useRef, useState } from "react";
import { team } from "@/lib/content";
import { Laptop, Server } from "./pictures";
import { prefersStill, useInView } from "./use-in-view";

/**
 * What a growing team costs to watch: the visitor sets how many developers there are, and the laptops
 * to look after pile up on one side while the other stays at one server. Below, three days every team
 * has, and what each side does about them. It grows the team by itself once, when it comes into view,
 * unless the visitor got there first.
 */

/** Each laptop's own light: no two are set up alike. */
const LAMPS = ["#62d99a", "#ffc24b", "#62d99a", "#ff7a6e", "#ffc24b"];

const fill = (text: string, size: number) => text.replace("{n}", String(size));

export function TeamScene() {
  const { ref, inView } = useInView<HTMLDivElement>(0.4);
  const [size, setSize] = useState<number>(team.size);
  const touched = useRef(false);
  const shown = useRef(false);

  useEffect(() => {
    if (!inView || shown.current || touched.current || prefersStill()) return;
    shown.current = true;
    let at: number = team.from;
    const timer = setInterval(() => {
      if (touched.current || at > team.size) return clearInterval(timer);
      setSize(at++);
    }, 170);
    return () => clearInterval(timer);
  }, [inView]);

  return (
    <div ref={ref}>
      <div className="max-w-2xl">
        <label htmlFor="team-size" className="flex items-baseline justify-between gap-4">
          <span className="text-lg font-medium">{team.control}</span>
          <output htmlFor="team-size" className="text-lg font-medium tabular-nums">
            {size} {team.unit}
          </output>
        </label>
        <input
          id="team-size"
          type="range"
          min={team.min}
          max={team.max}
          value={size}
          onChange={(event) => {
            touched.current = true;
            setSize(Number(event.target.value));
          }}
          className="team-range mt-3 block w-full"
          style={
            {
              "--at": `${((size - team.min) / (team.max - team.min)) * 100}%`,
            } as React.CSSProperties
          }
        />
      </div>

      <div className="mt-10 grid overflow-hidden rounded-xl lg:grid-cols-2">
        <div className="flex flex-col bg-[#f1ede4] p-7 sm:p-10">
          <div
            aria-hidden="true"
            className="grid h-36 grid-cols-6 content-center gap-x-3 gap-y-3 sm:h-64 sm:gap-x-5 sm:gap-y-3.5"
          >
            {Array.from({ length: size }, (_, i) => (
              <svg key={i} viewBox="-2 0 204 128" className="team-laptop w-full">
                <Laptop lamp={LAMPS[(i * 3) % LAMPS.length]} />
              </svg>
            ))}
          </div>
          <p className="mt-8 -ml-1.5 text-8xl leading-none font-light tracking-[-0.06em] tabular-nums sm:-ml-2.5 sm:text-[9rem]">
            {size}
          </p>
          <p className="mt-3 max-w-md text-lg leading-snug font-medium">{team.laptops}</p>
        </div>
        <div className="flex flex-col bg-[#111110] p-7 text-[#f7f5f0] sm:p-10">
          <div aria-hidden="true" className="flex h-36 items-center sm:h-64">
            <svg viewBox="0 0 200 216" className="h-full">
              <Server />
            </svg>
          </div>
          <p className="text-brand mt-8 -ml-0.5 text-8xl leading-none font-light tracking-[-0.06em] sm:-ml-1.5 sm:text-[9rem]">
            1
          </p>
          <p className="mt-3 max-w-md text-lg leading-snug font-medium">{team.server}</p>
        </div>
      </div>

      <ul className="mt-12 grid gap-x-10 gap-y-10 md:grid-cols-3">
        {team.days.map((day) => (
          <li key={day.what}>
            <h3 className="text-2xl leading-tight font-normal tracking-[-0.03em] text-balance">
              {day.what}
            </h3>
            <dl className="mt-4">
              <div className="border-border border-t py-3">
                <dt className="text-muted-foreground text-sm">{team.onLaptops}</dt>
                <dd className="mt-0.5 text-base">{fill(day.laptops, size)}</dd>
              </div>
              <div className="border-border border-t py-3">
                <dt className="text-brand-text text-sm font-medium">{team.onServer}</dt>
                <dd className="mt-0.5 text-base font-medium">{day.server}</dd>
              </div>
            </dl>
          </li>
        ))}
      </ul>
    </div>
  );
}
