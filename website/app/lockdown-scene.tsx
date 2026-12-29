"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { lockdown } from "@/lib/content";
import { Airlock } from "./airlock";
import { Dome, RobotDefs } from "./robot";
import { prefersStill, useInView } from "./use-in-view";

/**
 * The lockdown, for the visitor to attack: four things a robot in its pod might go for, and the
 * barrier that stops it on each side, with what that barrier is. The first attempt plays by itself;
 * the others are the visitor's.
 *
 * The server draws every attempt made, so a visitor without JavaScript, or who asked for less
 * motion, reads all four answers.
 */

type Target = (typeof lockdown.attempts)[number]["target"];

const ALL = lockdown.attempts.map((attempt) => attempt.target);

// Where each barrier is hit, and the quarter of the shield it is, around a pod centred on 280, 310.
const SIDES: Record<Target, { x: number; y: number; arc: string; look: string; place: string }> = {
  machine: {
    x: 48,
    y: 146,
    arc: "M-9 288A290 300 0 0 1 258 11",
    look: "left",
    place: "lg:col-start-1 lg:row-start-1",
  },
  pod: {
    x: 48,
    y: 474,
    arc: "M-9 332A290 300 0 0 0 258 609",
    look: "left",
    place: "lg:col-start-1 lg:row-start-2",
  },
  cluster: {
    x: 512,
    y: 146,
    arc: "M302 11A290 300 0 0 1 569 288",
    look: "right",
    place: "lg:col-start-3 lg:row-start-1",
  },
  outside: {
    x: 512,
    y: 474,
    arc: "M302 609A290 300 0 0 0 569 332",
    look: "right",
    place: "lg:col-start-3 lg:row-start-2",
  },
};

/** What the robot goes for, drawn like the rest of the page. */
function Picture({ target }: { target: Target }) {
  if (target === "pod")
    return (
      <svg viewBox="40 34 480 540" className="h-full text-[#62d99a]">
        <RobotDefs id="target" />
        <Dome id="target" name="" />
      </svg>
    );
  if (target === "outside")
    return (
      <svg viewBox="576 220 260 344" className="airlock h-full" data-light="bad">
        <Airlock id="target-airlock" />
      </svg>
    );
  if (target === "machine")
    return (
      <svg viewBox="0 0 200 216" className="h-full">
        <ellipse cx="100" cy="206" rx="86" ry="9" fill="#070b18" opacity=".6" />
        <rect x="24" y="6" width="152" height="196" rx="18" fill="#a9b5d6" />
        <path d="M146 6h12a18 18 0 0 1 18 18v160a18 18 0 0 1-18 18h-12z" fill="#66749f" />
        {[22, 82, 142].map((y) => (
          <g key={y}>
            <rect x="40" y={y} width="120" height="46" rx="10" fill="#0b1228" />
            <path
              d={`M56 ${y + 16}h50M56 ${y + 30}h34`}
              stroke="#47547f"
              strokeWidth="6"
              strokeLinecap="round"
            />
            <circle cx="140" cy={y + 23} r="7" fill="#ffc24b" />
          </g>
        ))}
      </svg>
    );
  return (
    <svg viewBox="0 0 240 216" className="h-full">
      <ellipse cx="120" cy="206" rx="100" ry="9" fill="#070b18" opacity=".6" />
      <path d="M120 60v70M120 130l-62 44M120 130l62 44" stroke="#8fb4ff" strokeWidth="8" />
      {[
        [84, 6],
        [18, 130],
        [150, 130],
      ].map(([x, y]) => (
        <g key={`${x} ${y}`}>
          <rect x={x} y={y} width="72" height="72" rx="18" fill="#a9b5d6" />
          <path d={`M${x + 52} ${y}h2a18 18 0 0 1 18 18v36a18 18 0 0 1-18 18h-2z`} fill="#66749f" />
          <rect x={x + 14} y={y + 14} width="44" height="44" rx="12" fill="#0b1228" />
          <circle cx={x + 36} cy={y + 36} r="8" fill="#9fd0ff" />
        </g>
      ))}
      <circle cx="120" cy="130" r="15" fill="#ffc24b" />
    </svg>
  );
}

export function LockdownScene() {
  const { ref, inView } = useInView<HTMLDivElement>(0.3);
  const [tried, setTried] = useState<readonly Target[]>(ALL);
  // The attempt being made or last made, numbered so that the same one can be made again.
  const [attempt, setAttempt] = useState<{ target: Target; number: number } | null>(null);
  const [struck, setStruck] = useState(false);
  const [touched, setTouched] = useState(false);
  const shown = useRef(false);

  // With motion, the story starts with nothing tried: set before the visitor gets here.
  useEffect(() => {
    if (prefersStill()) return;
    const frame = requestAnimationFrame(() => setTried([]));
    return () => cancelAnimationFrame(frame);
  }, []);

  const go = useCallback((target: Target) => {
    setStruck(false);
    setAttempt((last) => ({ target, number: (last?.number ?? 0) + 1 }));
  }, []);

  // The barrier is hit when the robot's request gets to it, and the answer comes with the hit.
  useEffect(() => {
    if (!attempt) return;
    const timer = setTimeout(
      () => {
        setStruck(true);
        setTried((all) => (all.includes(attempt.target) ? all : [...all, attempt.target]));
      },
      prefersStill() ? 0 : 480,
    );
    return () => clearTimeout(timer);
  }, [attempt]);

  useEffect(() => {
    if (!inView || touched || shown.current || prefersStill()) return;
    const timer = setTimeout(() => {
      shown.current = true;
      go(ALL[0]);
    }, 1200);
    return () => clearTimeout(timer);
  }, [inView, touched, go]);

  const last = lockdown.attempts.find((one) => one.target === attempt?.target);
  const done = tried.length === ALL.length;

  return (
    <div
      ref={ref}
      className="grid gap-4 lg:grid-cols-[1fr_minmax(0,30rem)_1fr] lg:grid-rows-2 lg:gap-x-8 lg:gap-y-6"
    >
      <div className="mx-auto w-full max-w-md lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:max-w-none lg:self-center">
        <svg
          viewBox="-30 -10 620 640"
          role="img"
          aria-label={lockdown.summary}
          data-look={attempt ? SIDES[attempt.target].look : undefined}
          data-busy={(inView && !struck) || undefined}
          className={`block w-full ${struck ? "text-[#ff7a6e]" : "text-[#62d99a]"}`}
        >
          <RobotDefs id="lockdown" />
          <g fill="none" strokeLinecap="round">
            {ALL.map((target) => {
              const hit = struck && attempt?.target === target;
              return (
                <path
                  key={hit ? `${target} ${attempt.number}` : target}
                  d={SIDES[target].arc}
                  className={hit ? "barrier-hit" : undefined}
                  stroke={hit ? "#ff7a6e" : tried.includes(target) ? "#dbe6ff" : "#47547f"}
                  strokeWidth={hit ? 14 : 8}
                />
              );
            })}
          </g>
          <Dome id="lockdown" name={lockdown.pod} mood={struck ? "surprised" : "calm"} />
          {attempt ? (
            <circle
              key={attempt.number}
              r="15"
              fill="#ff7a6e"
              stroke="#fff"
              strokeWidth="5"
              className="attempt"
              style={
                {
                  "--x": `${SIDES[attempt.target].x}px`,
                  "--y": `${SIDES[attempt.target].y}px`,
                } as React.CSSProperties
              }
            />
          ) : null}
        </svg>
        <p className="mt-3 min-h-14 text-center text-lg font-medium text-balance">
          {done ? lockdown.done : tried.length > 0 ? lockdown.invite : lockdown.start}
        </p>
        <p className="sr-only" aria-live="polite">
          {touched && struck && last ? `${last.title}: ${lockdown.stopped}. ${last.answer}` : ""}
        </p>
      </div>

      {lockdown.attempts.map((one) => {
        const answered = tried.includes(one.target);
        const hit = struck && attempt?.target === one.target;
        return (
          <div
            key={one.target}
            className={`relative grid grid-cols-[5.5rem_1fr] items-center gap-x-5 rounded-2xl border bg-[#121a33] p-5 transition-colors duration-300 has-[button:hover]:border-[#8fa0d6] lg:flex lg:flex-col lg:items-start lg:justify-between lg:gap-4 lg:p-6 ${SIDES[one.target].place} ${
              hit ? "border-[#ff7a6e]" : "border-[#2c3658]"
            }`}
          >
            <div
              aria-hidden="true"
              className="flex h-24 items-center justify-center lg:h-28 lg:justify-start [&>svg]:max-w-full"
            >
              <Picture target={one.target} />
            </div>
            <div className="min-w-0 lg:min-h-36">
              <h3 className="text-lg leading-snug font-semibold lg:text-xl">
                <button
                  type="button"
                  onClick={() => {
                    setTouched(true);
                    go(one.target);
                  }}
                  className="cursor-pointer text-left after:absolute after:inset-0 after:rounded-2xl focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:outline-offset-2 focus-visible:after:outline-[#ffc24b]"
                >
                  {one.title}
                </button>
              </h3>
              {answered ? (
                <p className="mt-1.5 text-[15px] leading-relaxed text-[#b3bcd6]">
                  <strong className="font-semibold text-[#ff7a6e]">{lockdown.stopped}.</strong>{" "}
                  {one.answer}
                </p>
              ) : (
                <p className="text-brand mt-1.5 text-[15px] font-medium">{lockdown.offer}</p>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
