"use client";

import { useCallback, useEffect, useState } from "react";
import { story } from "@/lib/content";
import { Dome, RobotDefs } from "./robot";
import { prefersStill, useInView } from "./use-in-view";

/**
 * How it works, in three steps on one stage: a role is filled in, pods made from it land on the
 * machine, and a developer connects to one, whose robot wakes up. It plays through once while it is
 * on screen, unless paused; clicking a step shows that one and leaves the visitor in charge.
 */

/** How long each step stays on stage, in milliseconds. */
const STAY = [5200, 5200, 7600];

function RoleCard({ small }: { small?: boolean }) {
  return (
    <div
      className={`rounded-2xl bg-[#0b1020] text-[#edf0fa] shadow-[0_24px_48px_-24px_rgba(11,16,32,0.55)] ${
        small ? "px-9 py-4 text-center" : "w-full max-w-md p-6 sm:p-8"
      }`}
    >
      <p className="text-brand text-sm font-medium">{story.role.label}</p>
      <p className={`font-semibold tracking-tight ${small ? "text-xl" : "text-3xl"}`}>
        {story.role.name}
      </p>
      {small ? null : (
        <dl className="mt-5">
          {story.role.rows.map((row, i) => (
            <div
              key={row.what}
              className="step-row grid grid-cols-[1fr_auto] items-center gap-4 border-t border-white/12 py-4"
              style={{ animationDelay: `${0.5 + i * 0.9}s` }}
            >
              <div className="min-w-0">
                <dt className="text-sm text-[#9aa3c2]">{row.what}</dt>
                <dd className="mt-0.5 text-lg font-medium">{row.value}</dd>
              </div>
              <svg viewBox="0 0 24 24" className="size-6 flex-none">
                <circle cx="12" cy="12" r="12" fill="#62d99a" />
                <path
                  d="M6.5 12.5l3.6 3.6 7.4-7.8"
                  fill="none"
                  stroke="#0b1020"
                  strokeWidth="2.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}

/** The pods, one after the other, from the role onto the machine. */
function PodsLand() {
  return (
    <div className="flex w-full flex-col items-center gap-7">
      <RoleCard small />
      <div className="w-full max-w-2xl">
        <div className="grid grid-cols-3 gap-2 px-2 sm:gap-6 sm:px-6">
          {story.pods.map((pod, i) => (
            <div
              key={pod}
              className="step-pod"
              style={
                {
                  animationDelay: `${0.5 + i * 0.75}s`,
                  "--from": `${(1 - i) * 100}%`,
                } as React.CSSProperties
              }
            >
              <svg viewBox="60 40 440 530" className="block w-full text-[#62d99a]">
                <RobotDefs id={`step-${pod}`} />
                <Dome id={`step-${pod}`} name="" />
              </svg>
            </div>
          ))}
        </div>
        {/* The machine they stand on, with each one's name where it lands */}
        <div className="bg-brand text-brand-foreground grid grid-cols-3 gap-2 rounded-xl px-2 py-2.5 text-center text-lg font-semibold sm:gap-6 sm:px-6">
          {story.pods.map((pod, i) => (
            <span key={pod} className="step-line" style={{ animationDelay: `${1 + i * 0.75}s` }}>
              {pod}
            </span>
          ))}
        </div>
        <p className="mt-3 text-center font-medium">{story.machine}</p>
      </div>
    </div>
  );
}

/** A developer types one command, and the robot in their pod wakes up. */
function Connect() {
  const [connected, setConnected] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setConnected(true), prefersStill() ? 0 : 2000);
    return () => clearTimeout(timer);
  }, []);

  return (
    <div className="grid w-full items-center gap-y-0 sm:grid-cols-[1.15fr_3.5rem_1fr]">
      <div className="min-h-48 min-w-0 rounded-2xl bg-[#0b1020] p-5 font-mono text-sm leading-7 text-[#f3f5fc] shadow-[0_24px_48px_-24px_rgba(11,16,32,0.55)] sm:p-6 sm:text-base sm:leading-8">
        <p className="font-sans text-sm text-[#9aa3c2]">{story.session.window}</p>
        <p className="step-type w-fit whitespace-nowrap">$ {story.session.command}</p>
        {connected ? (
          <>
            <p className="step-line text-[#62d99a]">{story.session.ready}</p>
            <p className="step-line" style={{ animationDelay: "0.9s" }}>
              {story.session.prompt} {story.session.run}
            </p>
          </>
        ) : null}
      </div>
      <div
        className={`mx-auto -mb-2 h-12 w-2.5 transition-colors duration-500 motion-reduce:transition-none sm:mx-0 sm:mb-0 sm:h-2.5 sm:w-[calc(100%+3rem)] ${connected ? "bg-[#1fa866]" : "bg-[#c9d3ea]"}`}
      />
      <div className="relative mx-auto w-full max-w-60 min-w-0 sm:max-w-none">
        <svg
          viewBox="60 40 440 530"
          data-busy={connected || undefined}
          className={`block w-full ${connected ? "text-[#62d99a]" : "text-[#9aa3c2]"}`}
        >
          <RobotDefs id="step-connect" />
          <Dome
            id="step-connect"
            name={`pod-${story.session.pod}`}
            mood={connected ? "calm" : "asleep"}
          />
        </svg>
      </div>
    </div>
  );
}

export function StepsScene() {
  const { ref, inView } = useInView<HTMLDivElement>(0.4);
  const [step, setStep] = useState(0);
  // Counts the times a step is put on stage, so that showing it again plays it again.
  const [showing, setShowing] = useState(0);
  const [playing, setPlaying] = useState(true);
  const running = playing && inView;

  const show = useCallback((next: number) => {
    setStep(next);
    setShowing((n) => n + 1);
  }, []);

  useEffect(() => {
    if (!running || prefersStill()) return;
    const timer = setTimeout(() => {
      if (step < story.steps.length - 1) show(step + 1);
      else setPlaying(false);
    }, STAY[step]);
    return () => clearTimeout(timer);
  }, [running, step, show]);

  const button = () => {
    if (playing) return setPlaying(false);
    show(0);
    setPlaying(true);
  };

  return (
    <div ref={ref} className="grid gap-6 lg:grid-cols-[23rem_1fr] lg:gap-10">
      <div className="flex min-w-0 flex-col">
        <ol className="grid gap-2">
          {story.steps.map((one, i) => {
            const on = step === i;
            return (
              <li key={one.title}>
                <button
                  type="button"
                  aria-current={on ? "step" : undefined}
                  onClick={() => {
                    setPlaying(false);
                    show(i);
                  }}
                  className={`relative w-full cursor-pointer overflow-hidden rounded-2xl p-5 text-left transition-colors sm:p-6 ${
                    on
                      ? "bg-card shadow-[0_16px_32px_-24px_rgba(11,16,32,0.4)]"
                      : "hover:bg-white/60"
                  }`}
                >
                  <span className="block text-xl font-semibold tracking-tight">{one.title}</span>
                  <span className="text-muted-foreground mt-1.5 block text-base leading-relaxed">
                    {one.text}
                  </span>
                  <span
                    key={on ? showing : "off"}
                    aria-hidden="true"
                    className={`bg-brand absolute inset-x-0 bottom-0 h-1 origin-left ${on ? "" : "hidden"} ${running ? "step-progress" : ""}`}
                    style={{ animationDuration: `${STAY[i]}ms` }}
                  />
                </button>
              </li>
            );
          })}
        </ol>
        <button
          type="button"
          onClick={button}
          className="text-muted-foreground hover:text-foreground mt-2 h-11 cursor-pointer self-start px-5 text-sm font-medium motion-reduce:hidden sm:px-6"
        >
          {playing ? "Pause" : "Play from the start"}
        </button>
      </div>

      <div className="border-border relative flex min-h-[34rem] min-w-0 items-center justify-center overflow-hidden rounded-3xl border bg-[#e6ebf7] p-5 sm:p-10">
        <p className="sr-only">{story.summary}</p>
        <div key={showing} aria-hidden="true" className="step-stage flex w-full justify-center">
          {step === 0 ? <RoleCard /> : step === 1 ? <PodsLand /> : <Connect />}
        </div>
      </div>
    </div>
  );
}
