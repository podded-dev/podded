import type { ReactNode } from "react";
import { rolesScene, steps, terminal } from "@/lib/content";
import { CodeWindow } from "./code-window";
import { PlayInView } from "./play-in-view";
import { timeline, type Window } from "./timeline";

// ——— Timeline ———
// One 14s loop, in percent. Each step's caption fills its bar while the scene acts the step out.
const LOOP_S = 14;
const LOOP = `${LOOP_S}s`;
const END = 94; // everything built so far fades out after this, and the loop starts again
const STEPS: Window[] = [
  [0, 30],
  [31, 60],
  [61, END],
];
const ROWS_AT = [4, 9, 14]; // the role's rows tick in
const POD_AT = [36, 44, 52]; // each pod lands in its slot
const COUNTS: Window[] = [
  [0, 37],
  [37, 45],
  [45, 53],
  [53, END],
];
const TRAVEL = 4; // how long a pod's loadout takes from the role to the machine
const TYPE: Window = [62, 66]; // eva types her ssh command
const SSH: Window = [66, 72]; // her key travels to her pod
const LINES_AT = [75, 78, 82]; // and the pod answers

const { fade, during, slide, sweep } = timeline(LOOP, END);

/** A dot that crosses its connector between two moments of the loop. */
const cross = (name: string, [a, b]: Window) =>
  `@keyframes ${name}{0%,${a}%{left:0;opacity:0}${a + 0.5}%{left:0;opacity:1}${b - 0.5}%{left:100%;opacity:1}${b}%,100%{left:100%;opacity:0}}\n.${name}{opacity:0;animation:${name} ${LOOP} linear infinite}`;

const CSS = [
  ...STEPS.map((w, i) => sweep(`rs-progress-${i}`, w)),
  ...STEPS.map((w, i) => during(`rs-step-${i}`, [w])),
  ...ROWS_AT.map((at, i) => slide(`rs-row-${i}`, at)),
  ...COUNTS.map((w, i) => during(`rs-count-${i}`, [w])),
  ...POD_AT.map((at, i) => slide(`rs-pod-${i}`, at)),
  ...POD_AT.flatMap((at, i) => [0, 1, 2].map((j) => fade(`rs-load-${i}-${j}`, at + 1 + j * 1.2))),
  ...POD_AT.map((at, i) => cross(`rs-send-${i}`, [at - TRAVEL, at])),
  cross("rs-key", SSH),
  `@keyframes rs-type{0%,${TYPE[0]}%{opacity:1;clip-path:inset(0 100% 0 0);animation-timing-function:steps(31,end)}${TYPE[1]}%,${END}%{opacity:1;clip-path:inset(0 0 0 0)}${END + 3}%,100%{opacity:0;clip-path:inset(0 0 0 0)}}\n.rs-type{clip-path:inset(0 100% 0 0);animation:rs-type ${LOOP} linear infinite}`,
  ...LINES_AT.map((at, i) => fade(`rs-line-${i}`, at)),
  fade("rs-connected", SSH[1]),
  `@keyframes rs-blink{0%,50%{opacity:1}51%,100%{opacity:0}}\n.rs-cursor{animation:rs-blink 1s steps(1) infinite}`,
  // Without motion: the finished picture, and nothing travelling or lighting up.
  `@media (prefers-reduced-motion: reduce){
[class*="rs-row-"],[class*="rs-pod-"],[class*="rs-load-"],[class*="rs-line-"],[class*="rs-progress-"],.rs-type,.rs-connected,.rs-count-3{animation:none;opacity:1;transform:none;clip-path:none}
[class*="rs-step-"],.rs-count-0,.rs-count-1,.rs-count-2{animation:none;opacity:0}
.rs-cursor{animation:none}
.rs-motion{display:none}}`,
].join("\n");

// What a role holds: one colour each, on the blueprint and as the loadout a pod receives.
const KIND = {
  repos: {
    onBlue: "#b9d0ff",
    onLight: "#2878f0",
    // A branch: two commits and a fork.
    icon: "M5 3.5v9M5 12.5a1.5 1.5 0 1 0 0 .01M11 5.5a1.5 1.5 0 1 0 0-.01M11 7c0 3-6 2.5-6 5",
  },
  tools: {
    onBlue: "#cfc6ff",
    onLight: "#6554e8",
    // A package.
    icon: "M8 2l5.5 3v6L8 14l-5.5-3V5zM2.5 5L8 8l5.5-3M8 8v6",
  },
  hosts: {
    onBlue: "#7fe3b5",
    onLight: "#34b27d",
    // A globe.
    icon: "M8 2.5a5.5 5.5 0 1 0 0 11a5.5 5.5 0 1 0 0-11M2.5 8h11M8 2.5c2.2 2.4 2.2 8.6 0 11M8 2.5c-2.2 2.4-2.2 8.6 0 11",
  },
} as const;

const POD_ICON = "M4.5 14V8a3.5 3.5 0 0 1 7 0v6M3 14h10";
const LOCK_ICON = "M4 7.5h8v6H4zM5.5 7.5V5.5a2.5 2.5 0 0 1 5 0v2";
const KEY_ICON = "M2.5 8a2.75 2.75 0 1 0 5.5 0a2.75 2.75 0 1 0-5.5 0M8 8h6M12 8v2.5";

function Glyph({ d, className, color }: { d: string; className?: string; color?: string }) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke={color ?? "currentColor"}
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className ?? "size-4"}
    >
      <path d={d} />
    </svg>
  );
}

// Where each step sits on a wide screen: captions on the first row, the scene on the second.
const COLUMN = ["lg:col-start-1", "lg:col-start-3", "lg:col-start-5"];
const GAP = ["lg:col-start-2", "lg:col-start-4"];

/** 01 — The role, written once: a blueprint. */
function RoleCard() {
  return (
    <div
      className="w-full max-w-[19rem] rounded-2xl p-4 text-white shadow-[0_20px_44px_-20px_rgba(23,60,150,0.7)]"
      style={{
        backgroundImage:
          "linear-gradient(rgba(255,255,255,0.07) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,0.07) 1px, transparent 1px), linear-gradient(135deg, #2a63d6, #173c96)",
        backgroundSize: "14px 14px, 14px 14px, 100% 100%",
      }}
    >
      <p className="font-mono text-[11px] tracking-[0.14em] text-[#b9d0ff] uppercase">
        {rolesScene.roleLabel}
      </p>
      <p className="mt-0.5 text-xl font-semibold">{rolesScene.role}</p>
      <ul className="mt-3 grid gap-2.5 border-y border-white/20 py-3 font-mono text-[11px]">
        {rolesScene.rows.map((row, i) => (
          <li key={row.kind} className={`rs-row-${i} flex items-center gap-2`}>
            <Glyph
              d={KIND[row.kind].icon}
              color={KIND[row.kind].onBlue}
              className="size-3.5 flex-none"
            />
            <span className="w-9 flex-none text-[#b9d0ff]">{row.kind}</span>
            <span className="min-w-0 flex-1 truncate">{row.value}</span>
            <span className="flex size-3.5 flex-none items-center justify-center rounded-full bg-[#5dd39e]">
              <Glyph d="M4.5 8.5l2.5 2.5 4.5-5.5" color="#0b1020" className="size-2.5" />
            </span>
          </li>
        ))}
      </ul>
      <p className="mt-3 flex items-center justify-between font-mono text-[11px] text-[#b9d0ff]">
        {rolesScene.count}
        <span className="grid font-sans text-lg leading-none font-semibold text-white">
          {COUNTS.map((_, n) => (
            <span key={n} className={`rs-count-${n} [grid-area:1/1]`}>
              {n}
            </span>
          ))}
        </span>
      </p>
    </div>
  );
}

/** 02 — Your machine, with a slot per pod: each pod lands with the role's repos, tools and hosts. */
function Machine() {
  return (
    <div className="w-full max-w-[19rem] rounded-2xl border border-dashed border-[#b3c2ea] bg-[#f5f8fe] p-4">
      <p className="text-muted-foreground flex items-center justify-between font-mono text-[11px] tracking-[0.14em] uppercase">
        {rolesScene.machine}
        <span className="flex items-center gap-1 tracking-normal normal-case">
          <Glyph d={LOCK_ICON} className="size-3" />
          {rolesScene.sealed}
        </span>
      </p>
      <ul className="mt-3 grid gap-2.5">
        {rolesScene.pods.map((name, i) => {
          const last = i === rolesScene.pods.length - 1;
          return (
            <li
              key={name}
              className="relative h-12 rounded-xl border border-dashed border-[#c9d4f2]"
            >
              <div
                className={`rs-pod-${i} border-border bg-card absolute -inset-px flex items-center gap-3 rounded-xl border px-3 shadow-[0_4px_12px_-6px_rgba(11,16,32,0.2)]`}
              >
                <span className="bg-brand-soft text-brand-text flex size-7 flex-none items-center justify-center rounded-lg">
                  <Glyph d={POD_ICON} className="size-4" />
                </span>
                <span className="font-mono text-sm">{name}</span>
                <span className="ml-auto flex gap-1">
                  {rolesScene.rows.map((row, j) => (
                    <span
                      key={row.kind}
                      className={`rs-load-${i}-${j} size-2.5 rounded-[3px]`}
                      style={{ background: KIND[row.kind].onLight }}
                    />
                  ))}
                </span>
              </div>
              {last ? (
                <div className="rs-connected absolute -inset-[3px] rounded-[14px] border-2 border-[#34b27d]">
                  <span className="bg-card absolute -top-2.5 right-3 rounded-full border border-[#34b27d] px-1.5 font-mono text-[10px] leading-4 text-[#1f7a52]">
                    ✓ {rolesScene.connected}
                  </span>
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** 03 — The developer's terminal: her key is the only way in. */
function Terminal() {
  const lines = [
    { text: `${terminal.ready} ${terminal.role}`, color: "#9aa3c2" },
    { text: rolesScene.session, color: "#5dd39e" },
    { text: `${terminal.prompt}:~$ ${terminal.run}`, color: "#8fb3f9" },
  ];
  return (
    <CodeWindow
      title={terminal.host}
      className="w-full max-w-[22rem] text-[11px] leading-[1.7] shadow-[0_20px_44px_-20px_rgba(11,16,32,0.6)]"
    >
      <div className="min-h-[7rem] px-3.5 py-3">
        <p className="rs-type w-fit whitespace-nowrap">$ {terminal.command}</p>
        {lines.map((line, i) => (
          <p key={line.text} className={`rs-line-${i}`} style={{ color: line.color }}>
            {line.text}
            {i === lines.length - 1 ? (
              <span className="rs-cursor ml-1 inline-block h-3 w-1.5 translate-y-0.5 bg-[#8fb3f9]" />
            ) : null}
          </p>
        ))}
      </div>
    </CodeWindow>
  );
}

/**
 * The way from one step to the next: a dashed line and an arrowhead, drawn pointing right. It turns
 * to point down when the steps stack, and `reverse` turns it round (the developer connects *to* the pod).
 */
function Connector({ reverse, children }: { reverse?: boolean; children: ReactNode }) {
  const turn = reverse ? "-rotate-90 lg:rotate-180" : "rotate-90 lg:rotate-0";
  return (
    <div className={`relative mx-auto h-4 w-12 flex-none lg:w-full ${turn}`}>
      <span className="absolute inset-x-0 top-1/2 border-t border-dashed border-[#9db4e8]" />
      <svg
        viewBox="0 0 8 10"
        className="absolute top-1/2 -right-0.5 h-2.5 w-2 -translate-y-1/2"
        fill="none"
        stroke="#7d9be0"
        strokeWidth={1.5}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M2 1.5L6 5 2 8.5" />
      </svg>
      <div className="rs-motion">{children}</div>
    </div>
  );
}

/**
 * "Roles once, pods for everyone", acted out on one sheet: a role written once on a blueprint card,
 * three pods landing from it on your machine (each with the role's repositories, tools and hosts),
 * and a developer connecting to her pod with her key. The three steps are its captions: each fills
 * its bar while the scene acts it out. CSS-timed; the drawings are decorative, the captions and the
 * summary carry the content.
 */
export function RolesScene() {
  const visuals = [<RoleCard key="role" />, <Machine key="machine" />, <Terminal key="terminal" />];
  const travellers = [
    POD_AT.map((_, i) => (
      <span key={i} className={`rs-send-${i} absolute top-1/2 -mt-1 -ml-1 flex gap-px`}>
        {rolesScene.rows.map((row) => (
          <span
            key={row.kind}
            className="size-2 rounded-[2px]"
            style={{ background: KIND[row.kind].onLight }}
          />
        ))}
      </span>
    )),
    <span
      key="key"
      className="rs-key bg-card absolute top-1/2 -mt-2.5 -ml-2.5 flex size-5 items-center justify-center rounded-full border border-[#34b27d] text-[#1f7a52]"
    >
      <Glyph d={KEY_ICON} className="size-3 rotate-90 lg:rotate-180" />
    </span>,
  ];

  return (
    <figure className="reveal border-border bg-card relative overflow-hidden rounded-3xl border">
      <style>{CSS}</style>
      {/* A drafting sheet: a faint dot grid, fading out toward the captions */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0"
        style={{
          backgroundImage: "radial-gradient(rgba(40,120,240,0.16) 1px, transparent 1px)",
          backgroundSize: "18px 18px",
          maskImage: "linear-gradient(to bottom, transparent 0, black 45%)",
        }}
      />
      <PlayInView className="relative">
        <ol className="grid gap-y-7 p-6 sm:p-8 lg:grid-cols-[1fr_3.5rem_1fr_3.5rem_1.25fr] lg:gap-y-10 lg:p-10">
          {steps.map((step, i) => (
            <li key={step.title} className="contents">
              <div className={`lg:row-start-1 ${COLUMN[i]}`}>
                <div className="flex items-center gap-3">
                  <span className="relative grid font-mono text-xs">
                    <span className="text-muted-foreground [grid-area:1/1]">0{i + 1}</span>
                    <span className={`rs-step-${i} text-brand-text bg-card [grid-area:1/1]`}>
                      0{i + 1}
                    </span>
                  </span>
                  <span className="bg-border relative h-0.5 flex-1 overflow-hidden rounded-full">
                    <span className={`rs-progress-${i} bg-brand absolute inset-0 rounded-full`} />
                  </span>
                </div>
                <h3 className="mt-4 text-lg font-semibold tracking-tight">{step.title}</h3>
                <p className="text-muted-foreground mt-1.5 max-w-sm text-sm leading-relaxed">
                  {step.text}
                </p>
              </div>
              <div
                aria-hidden="true"
                className={`flex items-center justify-center lg:row-start-2 ${COLUMN[i]}`}
              >
                {visuals[i]}
              </div>
              {i < 2 ? (
                <div
                  aria-hidden="true"
                  className={`flex items-center py-3 lg:row-start-2 lg:py-0 ${GAP[i]}`}
                >
                  <Connector reverse={i === 1}>{travellers[i]}</Connector>
                </div>
              ) : null}
            </li>
          ))}
        </ol>
      </PlayInView>
      <figcaption className="sr-only">{rolesScene.summary}</figcaption>
    </figure>
  );
}
