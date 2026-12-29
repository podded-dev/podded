"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { scene } from "@/lib/content";
import { Dome, RobotDefs } from "./robot";

/**
 * The hero's scene, which plays the product once and then waits for the visitor: an agent in a pod
 * installs its packages through the airlock (the egress proxy), is stopped at a host its role does
 * not list, and the refusal comes back as a request to allow or dismiss. Both buttons work.
 *
 * The server draws the last step, so a visitor without JavaScript, or who asked for less motion,
 * sees the whole story as a still.
 */

type Light = "idle" | "good" | "bad";
type Stage = { light: Light; open?: boolean; look?: boolean; busy?: boolean };
type Line = { tone: "command" | "good" | "bad"; text: string };
type Card = "hidden" | "ask" | "allowed" | "dismissed";

const TONES = { command: "text-[#f3f5fc]", good: "text-[#62d99a]", bad: "text-[#ff7a6e]" };
const COLORS = { good: "#62d99a", bad: "#ff7a6e" };

const LAST_STAGE: Stage = { light: "bad", look: true };
const LAST_LINES: Line[] = [
  { tone: "command", text: `$ ${scene.allowed.command}` },
  { tone: "good", text: scene.allowed.output },
  { tone: "command", text: `$ ${scene.blocked.command}` },
  { tone: "bad", text: scene.blocked.output },
];

// Where a request travels, across the drawing: out of the pod, up to the airlock's door, beyond it.
const POD = 480;
const DOOR = 590;
const OUTSIDE = 850;
const HEIGHT = 372;

// The airlock: its rim's bolts, and the hazard stripes on its door.
const BOLTS = Array.from({ length: 12 }, (_, i) => {
  const angle = ((i + 0.5) * Math.PI) / 6;
  return {
    x: (706 + 107 * Math.cos(angle)).toFixed(1),
    y: (HEIGHT + 107 * Math.sin(angle)).toFixed(1),
  };
});
const STRIPES = Array.from({ length: 8 }, (_, i) => `M${622 + i * 24} 372l10-16h11l-10 16z`).join(
  "",
);

/** Thrown inside a run that another one, or the visitor, has replaced. */
class Replaced extends Error {}

export function AirlockScene() {
  const [stage, setStage] = useState<Stage>(LAST_STAGE);
  const [lines, setLines] = useState<Line[]>(LAST_LINES);
  const [card, setCard] = useState<Card>("ask");
  const [playing, setPlaying] = useState(false);
  const [request, setRequest] = useState<{ host: string; tone: "good" | "bad" }>({
    host: scene.blocked.host,
    tone: "bad",
  });
  const packet = useRef<SVGGElement>(null);
  const replay = useRef<HTMLButtonElement>(null);
  const run = useRef(0);

  /** Takes over from whatever is playing, and returns the new run's number. */
  const take = useCallback(() => {
    packet.current?.getAnimations().forEach((animation) => animation.cancel());
    return ++run.current;
  }, []);

  const wait = useCallback(
    (ms: number, id: number) =>
      new Promise<void>((resolve, reject) =>
        setTimeout(() => (id === run.current ? resolve() : reject(new Replaced())), ms),
      ),
    [],
  );

  const travel = useCallback(
    async (from: number, to: number, ms: number, id: number, fade = false) => {
      const at = (x: number, opacity: number, offset?: number) => ({
        transform: `translate(${x}px, ${HEIGHT}px)`,
        opacity,
        offset,
      });
      packet.current?.animate([at(from, 1, 0), at(to, 1, 0.85), at(to, fade ? 0 : 1, 1)], {
        duration: ms,
        easing: "ease-in-out",
        fill: "forwards",
      });
      await wait(ms, id);
    },
    [wait],
  );

  const finish = useCallback(() => {
    take();
    setStage(LAST_STAGE);
    setLines(LAST_LINES);
    setCard("ask");
    setPlaying(false);
  }, [take]);

  const play = useCallback(async () => {
    const id = take();
    const type = async (command: string) => {
      setLines((all) => [...all, { tone: "command", text: "$ " }]);
      for (let n = 1; n <= command.length; n++) {
        await wait(38, id);
        setLines((all) => [
          ...all.slice(0, -1),
          { tone: "command", text: `$ ${command.slice(0, n)}` },
        ]);
      }
      await wait(250, id);
    };
    const print = (tone: Line["tone"], text: string) => setLines((all) => [...all, { tone, text }]);

    setPlaying(true);
    setCard("hidden");
    setLines([]);
    setStage({ light: "idle", busy: true });
    try {
      await wait(500, id);
      await type(scene.allowed.command);
      setRequest({ host: scene.allowed.host, tone: "good" });
      setStage({ light: "idle", look: true });
      await travel(POD, DOOR, 800, id);
      setStage({ light: "good", look: true, open: true });
      await wait(350, id);
      await travel(DOOR, OUTSIDE, 1000, id, true);
      print("good", scene.allowed.output);
      setStage({ light: "idle", busy: true });
      await wait(900, id);

      await type(scene.blocked.command);
      setRequest({ host: scene.blocked.host, tone: "bad" });
      setStage({ light: "idle", look: true });
      await travel(POD, DOOR, 800, id);
      setStage(LAST_STAGE);
      await wait(300, id);
      await travel(DOOR, POD + 20, 500, id, true);
      print("bad", scene.blocked.output);
      await wait(500, id);
      finish();
    } catch (error) {
      if (!(error instanceof Replaced)) throw error;
    }
  }, [finish, take, travel, wait]);

  const allow = async () => {
    const id = take();
    setCard("allowed");
    setRequest({ host: scene.blocked.host, tone: "good" });
    setStage({ light: "good", open: true, look: true });
    replay.current?.focus({ preventScroll: true });
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    try {
      await travel(POD, OUTSIDE, 1500, id, true);
      setStage({ light: "good", open: true });
    } catch (error) {
      if (!(error instanceof Replaced)) throw error;
    }
  };

  const dismiss = () => {
    take();
    setCard("dismissed");
    setStage({ light: "idle", busy: true });
    replay.current?.focus({ preventScroll: true });
  };

  useEffect(() => {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const frame = requestAnimationFrame(() => void play());
    return () => {
      cancelAnimationFrame(frame);
      take();
    };
  }, [play, take]);

  // The label is set in a monospaced face: its width follows from its length.
  const tagWidth = request.host.length * 10.2 + 34;
  const answer = card === "allowed" || card === "dismissed" ? scene.answers[card] : null;

  return (
    <div>
      <svg
        viewBox="0 0 920 600"
        role="img"
        aria-label={scene.summary}
        data-light={stage.light}
        data-open={stage.open || undefined}
        data-look={stage.look || undefined}
        data-busy={stage.busy || undefined}
        className="airlock block h-auto w-full overflow-visible"
      >
        <RobotDefs id="hero" />
        <defs>
          <linearGradient id="al-amber" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#ffdd93" />
            <stop offset=".45" stopColor="#ffc24b" />
            <stop offset="1" stopColor="#b87410" />
          </linearGradient>
          <linearGradient id="al-door" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#6b779f" />
            <stop offset="1" stopColor="#333e66" />
          </linearGradient>
          <linearGradient id="al-tunnel" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#8e9cc6" />
            <stop offset=".3" stopColor="#3c4a7c" />
            <stop offset="1" stopColor="#1a2449" />
          </linearGradient>
          <radialGradient id="al-glow">
            <stop offset="0" stopColor="currentColor" stopOpacity=".55" />
            <stop offset="1" stopColor="currentColor" stopOpacity="0" />
          </radialGradient>
          <clipPath id="al-hole">
            <circle cx="706" cy={HEIGHT} r="78" />
          </clipPath>
        </defs>

        <g fill="#070b18" opacity=".6">
          <ellipse cx="290" cy="566" rx="270" ry="24" />
          <ellipse cx="712" cy="560" rx="150" ry="18" />
        </g>
        <circle cx="706" cy={HEIGHT} r="215" fill="url(#al-glow)" />

        {/* The tunnel, then the pod in front of its end */}
        <path d="M450 326h170v92H450z" fill="url(#al-tunnel)" />
        <path d="M500 322h14v100h-14zM560 322h14v100h-14z" fill="url(#hero-metal)" />
        <path d="M470 352h150v40H470z" fill="#0d1531" />
        <Dome id="hero" name={scene.pod} mood={stage.light === "bad" ? "surprised" : "calm"} />

        {/* The airlock */}
        <path d="M618 470h176l22 86H596z" fill="#313d68" />
        <path d="M730 470h64l22 86h-86z" fill="#1c2549" />
        <circle cx="706" cy={HEIGHT} r="122" fill="url(#al-amber)" />
        <circle cx="706" cy={HEIGHT} r="92" fill="#7b4c08" />
        <circle cx="706" cy={HEIGHT} r="78" fill="#070c1d" />
        <g fill="#8a5a0d">
          {BOLTS.map((bolt) => (
            <circle key={`${bolt.x} ${bolt.y}`} cx={bolt.x} cy={bolt.y} r="5" />
          ))}
        </g>
        <g clipPath="url(#al-hole)">
          <g className="al-leaf al-leaf-top">
            <path d="M620 290h172v82H620z" fill="url(#al-door)" />
            <path d="M620 356h172v16H620z" fill="#ffc24b" />
            <path d={STRIPES} fill="#1b1407" />
          </g>
          <g className="al-leaf al-leaf-bottom">
            <path d="M620 372h172v84H620z" fill="url(#al-door)" />
            <path d="M620 372h172v3H620z" fill="#0b1020" />
          </g>
        </g>
        <rect
          x="668"
          y="228"
          width="76"
          height="30"
          rx="15"
          fill="#1a2347"
          stroke="#d6922a"
          strokeWidth="3"
        />
        <circle cx="706" cy="243" r="8" className="rb-lamp" />
        <text x="706" y="534" textAnchor="middle" className="rb-name">
          {scene.proxy}
        </text>

        {/* The request on its way */}
        <g ref={packet} opacity="0">
          <circle r="13" fill={COLORS[request.tone]} />
          <circle r="5" fill="#fff" />
          <g className="al-tag">
            <rect
              x={-tagWidth / 2}
              y="-70"
              width={tagWidth}
              height="38"
              rx="19"
              fill="#0b1020"
              stroke={COLORS[request.tone]}
              strokeWidth="2"
            />
            <text y="-45" textAnchor="middle" className="al-tag-text">
              {request.host}
            </text>
          </g>
        </g>
      </svg>

      <div className="mt-1 grid gap-3.5 sm:grid-cols-[1.15fr_1fr]">
        <div className="min-h-[166px] min-w-0 rounded-[14px] border border-[#2c3658] bg-[#121a33] px-[18px] py-3.5 font-mono text-[13px] leading-[1.7] sm:text-sm sm:leading-[1.7]">
          <p className="text-[13px] text-[#b3bcd6]">{scene.terminal}</p>
          {lines.map((line, i) => (
            <p key={i} className={`break-words ${TONES[line.tone]}`}>
              {line.text}
            </p>
          ))}
        </div>

        <div
          aria-live="polite"
          className={`flex min-w-0 flex-col justify-between gap-2.5 rounded-[14px] border border-[#2c3658] bg-[#121a33] px-[18px] py-3.5 transition-[opacity,transform] duration-300 motion-reduce:transition-none ${
            card === "hidden" ? "invisible translate-y-2.5 opacity-0" : ""
          }`}
        >
          <p className="text-[17px] leading-relaxed font-semibold">
            {answer ? answer.title : scene.ask.title}
            <span className="block font-mono text-[15px] font-medium text-[#ffc24b]">
              {scene.blocked.host}
            </span>
          </p>
          <p className="text-sm leading-normal text-[#b3bcd6]">
            {answer ? answer.text : scene.ask.text}
          </p>
          <div className={`flex gap-2.5 ${answer ? "invisible" : ""}`}>
            <button
              type="button"
              onClick={allow}
              className="h-11 cursor-pointer rounded-[10px] bg-[#f3f5fc] px-[18px] text-[15px] font-semibold text-[#0b1020] transition-colors hover:bg-white"
            >
              {scene.ask.allow}
            </button>
            <button
              type="button"
              onClick={dismiss}
              className="h-11 cursor-pointer rounded-[10px] border border-[#47547f] px-[18px] text-[15px] font-semibold transition-colors hover:border-[#f3f5fc]"
            >
              {scene.ask.dismiss}
            </button>
          </div>
        </div>
      </div>

      <div className="mt-1 flex items-center justify-between gap-3 text-[13px] text-[#b3bcd6]">
        <span>{scene.note}</span>
        <button
          ref={replay}
          type="button"
          onClick={() => (playing ? finish() : void play())}
          className="h-11 cursor-pointer rounded-lg px-1.5 text-sm font-medium transition-colors hover:text-white"
        >
          {playing ? scene.skip : scene.replay}
        </button>
      </div>
    </div>
  );
}
