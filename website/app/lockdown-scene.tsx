import { diagram } from "@/lib/content";
import { Box, makeIso, onFloor, path, Pod, PodDefs, poly, type Pt, type Signal } from "./iso";
import { PlayInView } from "./play-in-view";
import { timeline, type Window } from "./timeline";

// ——— Timeline ———
// One 16s loop, in percent. Three attempts stopped by the pods' own shields go by quickly, in the
// first four and a half seconds; the rest belongs to the point of the scene: two requests through
// the airlock, which checks the role's allowlist and logs each one by pod. The loop waits for the
// visitor to reach the scene (PlayInView), so it is seen from the first attempt.
const LOOP_S = 16;
const LOOP = `${LOOP_S}s`;
const END = 95;
const ATTEMPTS = [
  { key: "machine", window: [2, 10] as Window, go: 2.5, hit: 5.5, back: 8 },
  { key: "pod", window: [11, 19] as Window, go: 11.5, hit: 14.5, back: 17 },
  { key: "cluster", window: [20, 28] as Window, go: 20.5, hit: 23.5, back: 26 },
] as const;
const ALLOWED = { window: [30, 60] as Window, go: 31, gate: 40, out: 50 };
const BLOCKED = { window: [62, 93] as Window, go: 63, gate: 72 };
const LOGGED = [ALLOWED.out, BLOCKED.gate + 3]; // when each entry lands in the log
const STEPS: Window[] = [...ATTEMPTS.map((a) => a.window), ALLOWED.window, BLOCKED.window];

// Each pod's shield turns red while something hits it (ben's attempt hits eva's too).
const SHIELD_HITS: Window[][] = [
  [[ATTEMPTS[0].hit, ATTEMPTS[0].hit + 4]],
  [[ATTEMPTS[1].hit, ATTEMPTS[1].hit + 4]],
  [
    [ATTEMPTS[1].hit, ATTEMPTS[1].hit + 4],
    [ATTEMPTS[2].hit, ATTEMPTS[2].hit + 4],
  ],
];

const LINE = 17; // the log's line height
const SCAN = 84; // how far the airlock's scan line travels down the allowlist

const { fade, during, flash, sweep } = timeline(LOOP, END);

const CSS = [
  ...STEPS.map((w, i) => during(`ld-spot-${i}`, [w])),
  ...STEPS.map((w, i) => during(`ld-stage-${i}`, [w])),
  ...STEPS.map((w, i) => sweep(`ld-rail-${i}`, w)),
  ...ATTEMPTS.map((a) => fade(`ld-tag-${a.key}`, a.hit)),
  ...SHIELD_HITS.map((windows, i) => during(`ld-shield-${i}`, windows)),
  ...ATTEMPTS.map(
    (a, i) =>
      `@keyframes ld-ripple-${i}{0%,${a.hit}%{opacity:0;transform:scale(.3)}${a.hit + 0.5}%{opacity:.9}${a.hit + 4}%,100%{opacity:0;transform:scale(1.9)}}\n.ld-ripple-${i}{opacity:0;transform-box:fill-box;transform-origin:center;animation:ld-ripple-${i} ${LOOP} ease-out infinite}`,
  ),
  ...[ALLOWED.gate - 2, BLOCKED.gate - 2].map(
    (at, i) =>
      `@keyframes ld-scan-${i}{0%,${at}%{opacity:0;transform:translateY(0)}${at + 0.3}%{opacity:1}${at + 2}%{opacity:1;transform:translateY(${SCAN}px)}${at + 2.5}%,100%{opacity:0;transform:translateY(${SCAN}px)}}\n.ld-scan-${i}{opacity:0;animation:ld-scan-${i} ${LOOP} linear infinite}`,
  ),
  during("ld-row-ok", [[ALLOWED.gate, ALLOWED.gate + 10]]),
  during("ld-list-no", [[BLOCKED.gate, BLOCKED.gate + 9]]),
  fade("ld-reject", BLOCKED.gate),
  flash("ld-lock-ok", ALLOWED.gate - 1),
  flash("ld-lock-no", BLOCKED.gate - 1),
  flash("ld-host-ok", ALLOWED.out - 1),
  `@keyframes ld-tail{0%{opacity:1;transform:translateY(0)}${LOGGED[0]}%{transform:translateY(0)}${LOGGED[0] + 1.5}%,${LOGGED[1]}%{transform:translateY(-${LINE}px)}${LOGGED[1] + 1.5}%,${END}%{opacity:1;transform:translateY(-${2 * LINE}px)}${END + 2}%{opacity:0;transform:translateY(-${2 * LINE}px)}${END + 3}%{opacity:0;transform:translateY(0)}100%{opacity:1;transform:translateY(0)}}\n.ld-tail{animation:ld-tail ${LOOP} cubic-bezier(.3,.7,.4,1) infinite}`,
  // Without motion: the finished picture, and no highlights or travelling requests.
  `@media (prefers-reduced-motion: reduce){
[class*="ld-tag-"],.ld-reject,[class*="ld-rail-"]{animation:none;opacity:1;transform:none}
.ld-tail{animation:none;transform:translateY(-${2 * LINE}px)}
[class*="ld-spot-"],[class*="ld-stage-"],[class*="ld-shield-"],[class*="ld-ripple-"],[class*="ld-scan-"],.ld-row-ok,.ld-list-no,[class*="ld-lock-"],.ld-host-ok{animation:none;opacity:0}
.ld-motion{display:none}}`,
].join("\n");

/** A request travelling `d`: out from `go`, to the end at `hit`, and (if `back`) home again. */
function Packet({
  d,
  color,
  go,
  hit,
  back,
}: {
  d: string;
  color: string;
  go: number;
  hit: number;
  back?: number;
}) {
  const t = (v: number) => (v / 100).toFixed(4);
  const motion = back
    ? { keyPoints: "0;0;1;0;0", keyTimes: `0;${t(go)};${t(hit)};${t(back)};1` }
    : { keyPoints: "0;0;1;1", keyTimes: `0;${t(go)};${t(hit)};1` };
  const gone = back ?? hit + 1;
  return (
    <circle r={4.5} fill={color} opacity={0}>
      <animateMotion
        path={d}
        dur={LOOP}
        repeatCount="indefinite"
        calcMode="linear"
        keyPoints={motion.keyPoints}
        keyTimes={motion.keyTimes}
      />
      <animate
        attributeName="opacity"
        values="0;0;1;1;0;0"
        keyTimes={`0;${t(go)};${t(go + 0.5)};${t(gone - 0.5)};${t(gone)};1`}
        dur={LOOP}
        repeatCount="indefinite"
      />
    </circle>
  );
}

/** A small rounded tag, as on the rest of the page. */
function Tag({
  at: [x, y],
  text,
  tone,
  className,
}: {
  at: Pt;
  text: string;
  tone: "red" | "green";
  className?: string;
}) {
  const w = text.length * 6.1 + 20;
  const red = tone === "red";
  return (
    <g className={className}>
      <g filter="url(#ld-lift)">
        <rect
          x={x - w / 2}
          y={y - 11}
          width={w}
          height={22}
          rx={11}
          fill={red ? "#2d1518" : "#0f2620"}
          stroke={red ? "#f0847c" : "#5dd39e"}
          strokeOpacity={0.8}
        />
      </g>
      <text
        x={x}
        y={y + 3.5}
        textAnchor="middle"
        className="st-chip"
        fill={red ? "#f6b0aa" : "#d7def5"}
      >
        {text}
      </text>
    </g>
  );
}

/** A robot reacting at `at` (percent of the loop): antenna and eyes light up for a moment. */
const react = (color: string, at: number): Signal => ({
  color,
  values: "0;0;1;1;0;0",
  keyTimes: `0;${(at / 100).toFixed(4)};${((at + 1) / 100).toFixed(4)};${((at + 6) / 100).toFixed(4)};${((at + 8) / 100).toFixed(4)};1`,
  dur: LOOP,
  className: "ld-motion",
});
const RED = "#f0847c";
const GREEN = "#5dd39e";
const REACTIONS: Signal[][] = [
  [react(RED, ATTEMPTS[0].hit), react(GREEN, ALLOWED.out)],
  [react(RED, ATTEMPTS[1].hit), react(RED, BLOCKED.gate)],
  [react(RED, ATTEMPTS[2].hit)],
];

// ——— Geometry ———
const W = 960;
const H = 500;

const ISO = makeIso(250, 112, 1.35);
const { p } = ISO;

// The deck: your machine, seen from above, with what pods must never touch at the back.
const DECK = { x: [0, 300], y: [0, 150], z: [0, 16] } as const;
const FLOOR = DECK.z[1];
const MACHINE = { x: [0, 70], y: [0, 50], z: [FLOOR, 58] } as const;
const CLUSTER = { x: [150, 220], y: [0, 50], z: [FLOOR, 62] } as const;

// Pods in a row at the front, each inside its shield; pipes lead to the airlock on the right edge.
const POD_XS = [60, 150, 240];
const POD_Y = 112;
const POD_R = 24;
const POD_H = 44;
const PIPE_Y = 142;
const TRUNK_X = 270;
const LOCK = { x: [284, 320], y: [60, 100], z: [FLOOR, 74] } as const;
const DOOR_Y = 80;

// Outside, on the right, in screen space: the allowlist the airlock checks, the hosts, the log.
const LIST = { x: 640, y: 46, w: 260, h: 140 };
const ALLOWED_HOST = { x: 760, y: 214, w: 160, h: 26 };
const BLOCKED_HOST = { x: 760, y: 288, w: 160, h: 26 };
const LOG = { x: 598, y: 344, w: 340, h: 112 };

const WORLD = { cx: 480, cy: 1520, r: 1100 };
const RAIL = { y: 474, x0: 40, w: 160, gap: 20 };

const STARS: [number, number][] = [
  [40, 40],
  [130, 90],
  [230, 30],
  [380, 60],
  [520, 40],
  [600, 150],
  [60, 250],
  [120, 380],
  [300, 420],
  [930, 30],
  [940, 250],
  [560, 260],
];

/** The point just above the middle of a block's top, where its label floats. */
function above(b: {
  x: readonly [number, number];
  y: readonly [number, number];
  z: readonly [number, number];
}): Pt {
  const [x, y] = p((b.x[0] + b.x[1]) / 2, (b.y[0] + b.y[1]) / 2, b.z[1]);
  return [x, y - 30];
}

/** A flat label floating over something on the deck: its name, and what it holds. */
function BlockLabel({ at: [x, y], name, note }: { at: Pt; name: string; note?: string }) {
  const w = Math.max(name.length * 6.1, (note?.length ?? 0) * 5.5) + 24;
  const h = note ? 36 : 22;
  return (
    <g>
      <g filter="url(#ld-lift)">
        <rect
          x={x - w / 2}
          y={y - h / 2}
          width={w}
          height={h}
          rx={10}
          fill="#1a2246"
          stroke="#8fb3f9"
          strokeOpacity={0.5}
        />
      </g>
      <text x={x} y={note ? y - 2 : y + 3.5} textAnchor="middle" className="st-chip" fill="#d7def5">
        {name}
      </text>
      {note ? (
        <text x={x} y={y + 12} textAnchor="middle" className="st-mini" fill="#9aa3c2">
          {note}
        </text>
      ) : null}
    </g>
  );
}

/** A pod's shield: an ellipse around the whole pod, dome included. */
function shield(x: number) {
  const [bx, by] = p(x, POD_Y, FLOOR);
  const top = by - POD_H * ISO.k - ISO.rx(POD_R) * 0.92;
  const bottom = by + ISO.ry(POD_R);
  return { cx: bx, cy: (top + bottom) / 2, rx: ISO.rx(POD_R) + 10, ry: (bottom - top) / 2 + 10 };
}

/** Where a line from the shield's centre toward `target` meets the shield. */
function impact(s: ReturnType<typeof shield>, [tx, ty]: Pt): Pt {
  const a = Math.atan2((ty - s.cy) / s.ry, (tx - s.cx) / s.rx);
  return [s.cx + s.rx * Math.cos(a), s.cy + s.ry * Math.sin(a)];
}

/**
 * The lockdown, acted out on the station: every pod sealed inside its own shield, the machine and
 * the cluster behind them. Three attempts hit a shield; the only way out is the airlock, the
 * egress proxy, which checks the role's allowlist and logs each request by pod. Decorative: the
 * label and the log carry the content.
 */
export function LockdownScene() {
  const shields = POD_XS.map(shield);
  const robot = (i: number): Pt => [shields[i].cx, p(POD_XS[i], POD_Y, FLOOR + POD_H)[1] - 14];

  // The three attempts: ana at the machine, ben at eva's pod, eva at the cluster.
  const targets: Pt[] = [
    p((MACHINE.x[0] + MACHINE.x[1]) / 2, MACHINE.y[1], 37),
    [shields[2].cx, shields[2].cy],
    p((CLUSTER.x[0] + CLUSTER.x[1]) / 2, CLUSTER.y[1], 39),
  ];
  const actors = [0, 1, 2];
  const hits = actors.map((pod, i) => impact(shields[pod], targets[i]));
  const reach = (i: number) =>
    `M${robot(actors[i])[0]} ${robot(actors[i])[1]} L${hits[i][0]} ${hits[i][1]}`;
  // Each tag sits just past the hit, toward what was reached for; above it when that is a pod.
  const tagAt = (i: number): Pt => {
    const [hx, hy] = hits[i];
    if (i === 1) return [hx, hy - 34];
    const [tx, ty] = targets[i];
    const len = Math.hypot(tx - hx, ty - hy) || 1;
    return [hx + ((tx - hx) / len) * 26, hy + ((ty - hy) / len) * 26 - 6];
  };

  // The one way out: pod → pipe → trunk → airlock.
  const inside = (x: number) =>
    path(
      p(x, POD_Y + POD_R, FLOOR),
      p(x, PIPE_Y, FLOOR),
      p(TRUNK_X, PIPE_Y, FLOOR),
      p(TRUNK_X, DOOR_Y, FLOOR),
      p(LOCK.x[0] + 14, DOOR_Y, FLOOR),
    );
  const door = p(LOCK.x[1], DOOR_Y, FLOOR + 24);
  const lockTop = p((LOCK.x[0] + LOCK.x[1]) / 2, DOOR_Y, LOCK.z[1]);
  const lockGlow = p((LOCK.x[0] + LOCK.x[1]) / 2, DOOR_Y, FLOOR + 28);
  const toAllowed = `M${door[0]} ${door[1]} C${door[0] + 90} ${door[1] - 10} ${ALLOWED_HOST.x - 90} ${ALLOWED_HOST.y + 13} ${ALLOWED_HOST.x} ${ALLOWED_HOST.y + 13}`;
  const toBlocked = `M${door[0]} ${door[1] + 6} C${door[0] + 90} ${door[1] + 6} ${BLOCKED_HOST.x - 90} ${BLOCKED_HOST.y + 13} ${BLOCKED_HOST.x} ${BLOCKED_HOST.y + 13}`;

  const spots: Pt[] = [
    [(shields[0].cx + targets[0][0]) / 2, (shields[0].cy + targets[0][1]) / 2],
    [(shields[1].cx + shields[2].cx) / 2, shields[1].cy],
    [(shields[2].cx + targets[2][0]) / 2, (shields[2].cy + targets[2][1]) / 2],
    lockGlow,
    lockGlow,
  ];

  const listRow = (i: number) => LIST.y + 54 + i * 22;

  return (
    <figure className="relative mx-auto overflow-hidden rounded-3xl">
      <style>{CSS}</style>
      <PlayInView>
        <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={diagram.srSummary} className="w-full">
          <defs>
            <PodDefs prefix="ld" />
            <radialGradient id="ld-space" cx="40%" cy="30%" r="85%">
              <stop offset="0%" stopColor="#151f47" />
              <stop offset="100%" stopColor="#0b1020" />
            </radialGradient>
            <radialGradient id="ld-spot">
              <stop offset="0%" stopColor="#2878f0" stopOpacity={0.24} />
              <stop offset="100%" stopColor="#2878f0" stopOpacity={0} />
            </radialGradient>
            <linearGradient
              id="ld-world"
              gradientUnits="userSpaceOnUse"
              x1="0"
              y1="420"
              x2="0"
              y2="500"
            >
              <stop offset="0%" stopColor="#1d3a84" />
              <stop offset="100%" stopColor="#0b1534" />
            </linearGradient>
            <linearGradient id="ld-dock" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#0b1020" stopOpacity={0} />
              <stop offset="55%" stopColor="#0b1020" stopOpacity={0.75} />
              <stop offset="100%" stopColor="#0b1020" stopOpacity={0.9} />
            </linearGradient>
            <linearGradient id="ld-deck" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#3b4a88" />
              <stop offset="100%" stopColor="#222d5a" />
            </linearGradient>
            <linearGradient id="ld-rail-fill" x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stopColor="#2878f0" />
              <stop offset="100%" stopColor="#8fb3f9" />
            </linearGradient>
            <linearGradient id="ld-scanline" x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stopColor="#ffd43b" stopOpacity={0} />
              <stop offset="50%" stopColor="#ffd43b" stopOpacity={0.9} />
              <stop offset="100%" stopColor="#ffd43b" stopOpacity={0} />
            </linearGradient>
            {/* The shields' honeycomb */}
            <pattern id="ld-hex" width="12" height="20.8" patternUnits="userSpaceOnUse">
              <path
                d="M6 0l6 3.46v6.93L6 13.86 0 10.4V3.46zM0 13.86v6.94M12 13.86v6.94"
                fill="none"
                stroke="#8fb3f9"
                strokeOpacity={0.22}
                strokeWidth={0.6}
              />
            </pattern>
            <clipPath id="ld-log-lines">
              <rect x={LOG.x} y={LOG.y + 32} width={LOG.w} height={51} />
            </clipPath>
            <filter id="ld-lift" x="-20%" y="-30%" width="140%" height="190%">
              <feDropShadow
                dx="0"
                dy="8"
                stdDeviation="8"
                floodColor="#02040d"
                floodOpacity="0.55"
              />
            </filter>
            <filter id="ld-haze" x="-10%" y="-10%" width="120%" height="120%">
              <feGaussianBlur stdDeviation="5" />
            </filter>
          </defs>

          {/* Space, the planet below, and a spotlight on what is being acted out */}
          <rect width={W} height={H} fill="url(#ld-space)" />
          {STARS.map(([x, y], i) => (
            <circle
              key={`${x}-${y}`}
              cx={x}
              cy={y}
              r={i % 3 ? 0.9 : 1.3}
              fill="#ffffff"
              opacity={0.6}
              className={i % 3 === 0 ? "st-twinkle" : undefined}
            />
          ))}
          <circle cx={WORLD.cx} cy={WORLD.cy} r={WORLD.r} fill="url(#ld-world)" />
          <circle
            cx={WORLD.cx}
            cy={WORLD.cy}
            r={WORLD.r + 5}
            fill="none"
            stroke="#4f8ff7"
            strokeOpacity={0.4}
            strokeWidth={10}
            filter="url(#ld-haze)"
          />
          <circle
            cx={WORLD.cx}
            cy={WORLD.cy}
            r={WORLD.r}
            fill="none"
            stroke="#9cc6ff"
            strokeOpacity={0.7}
            strokeWidth={1.2}
          />
          {spots.map(([cx, cy], i) => (
            <ellipse
              key={i}
              className={`ld-spot-${i}`}
              cx={cx}
              cy={cy}
              rx={170}
              ry={120}
              fill="url(#ld-spot)"
            />
          ))}

          {/* The deck: your machine */}
          <Box
            p={p}
            x={DECK.x}
            y={DECK.y}
            z={DECK.z}
            top="url(#ld-deck)"
            left="#1b2347"
            right="#131936"
            edge="rgba(143,179,249,0.3)"
          />
          {[
            ...[70, 100, 130, 160, 190, 220, 250].map((x) => p(x, DECK.y[1], FLOOR / 2)),
            ...[14, 38, 120, 140].map((y) => p(DECK.x[1], y, FLOOR / 2)),
          ].map(([x, y], i) => (
            <circle
              key={`${x}-${y}`}
              cx={x}
              cy={y}
              r={1.8}
              fill="#ffe08a"
              className="st-light"
              style={{ animationDelay: `${i * 0.22}s` }}
            />
          ))}

          {/* What pods must never touch: the machine itself, and the cluster */}
          <Box
            p={p}
            x={MACHINE.x}
            y={MACHINE.y}
            z={MACHINE.z}
            top="#4a578f"
            left="#2c3666"
            right="#222a55"
            edge="rgba(143,179,249,0.45)"
          />
          <Box
            p={p}
            x={CLUSTER.x}
            y={CLUSTER.y}
            z={CLUSTER.z}
            top="#4a578f"
            left="#2c3666"
            right="#222a55"
            edge="rgba(143,179,249,0.45)"
          />
          {[165, 185, 205].map((x) => (
            <circle
              key={x}
              cx={p(x, 25, CLUSTER.z[1])[0]}
              cy={p(x, 25, CLUSTER.z[1])[1]}
              r={4.5}
              fill="none"
              stroke="#8fb3f9"
              strokeOpacity={0.6}
            />
          ))}
          <g stroke="#8fb3f9" strokeOpacity={0.35}>
            {[14, 25, 36].map((y) => (
              <line
                key={y}
                x1={p(10, y, MACHINE.z[1])[0]}
                y1={p(10, y, MACHINE.z[1])[1]}
                x2={p(60, y, MACHINE.z[1])[0]}
                y2={p(60, y, MACHINE.z[1])[1]}
              />
            ))}
          </g>
          <BlockLabel at={above(MACHINE)} name={diagram.machine} note={diagram.machineHas} />
          <BlockLabel at={above(CLUSTER)} name={diagram.cluster} />

          {/* Pipes: the one way out, from every pod to the airlock */}
          <g
            stroke="#4a5a9c"
            strokeWidth={4}
            strokeLinecap="round"
            strokeLinejoin="round"
            fill="none"
          >
            {POD_XS.map((x) => (
              <path key={x} d={path(p(x, POD_Y + POD_R - 4, FLOOR), p(x, PIPE_Y, FLOOR))} />
            ))}
            <path
              d={path(
                p(POD_XS[0], PIPE_Y, FLOOR),
                p(TRUNK_X, PIPE_Y, FLOOR),
                p(TRUNK_X, DOOR_Y, FLOOR),
                p(LOCK.x[0] + 4, DOOR_Y, FLOOR),
              )}
            />
          </g>
          <g className="ld-motion">
            <Packet d={inside(POD_XS[0])} color={GREEN} go={ALLOWED.go} hit={ALLOWED.gate} />
            <Packet d={inside(POD_XS[1])} color={RED} go={BLOCKED.go} hit={BLOCKED.gate} />
          </g>

          {/* Pods, each sealed inside its own shield */}
          {diagram.pods.map((name, i) => {
            const s = shields[i];
            return (
              <g key={name}>
                <Pod
                  iso={ISO}
                  prefix="ld"
                  x={POD_XS[i]}
                  y={POD_Y}
                  floor={FLOOR}
                  r={POD_R}
                  h={POD_H}
                  tip={i === 1 ? RED : "#ffd43b"}
                  signal={REACTIONS[i]}
                />
                <text
                  transform={onFloor(p(POD_XS[i] - 8, POD_Y + POD_R + 12, FLOOR))}
                  className="st-label"
                  fill="#d7def5"
                >
                  {name}
                </text>
                <ellipse
                  cx={s.cx}
                  cy={s.cy}
                  rx={s.rx}
                  ry={s.ry}
                  fill="url(#ld-hex)"
                  stroke="#8fb3f9"
                  strokeOpacity={0.35}
                />
                <ellipse
                  className={`ld-shield-${i}`}
                  cx={s.cx}
                  cy={s.cy}
                  rx={s.rx}
                  ry={s.ry}
                  fill={RED}
                  fillOpacity={0.1}
                  stroke={RED}
                  strokeWidth={1.8}
                />
              </g>
            );
          })}

          {/* The attempts: each one reaches out, and stops at its own pod's shield */}
          <g className="ld-motion">
            {ATTEMPTS.map((a, i) => (
              <Packet key={a.key} d={reach(i)} color={RED} go={a.go} hit={a.hit} back={a.back} />
            ))}
          </g>
          {ATTEMPTS.map((a, i) => (
            <circle
              key={a.key}
              className={`ld-ripple-${i}`}
              cx={hits[i][0]}
              cy={hits[i][1]}
              r={14}
              fill="none"
              stroke={RED}
              strokeWidth={2}
            />
          ))}

          {/* The airlock: the egress proxy, the one way out */}
          <circle
            className="ld-lock-ok"
            cx={lockGlow[0]}
            cy={lockGlow[1]}
            r={42}
            fill={GREEN}
            fillOpacity={0.3}
          />
          <circle
            className="ld-lock-no"
            cx={lockGlow[0]}
            cy={lockGlow[1]}
            r={42}
            fill={RED}
            fillOpacity={0.4}
          />
          <Box
            p={p}
            x={LOCK.x}
            y={LOCK.y}
            z={LOCK.z}
            top="#5a5f8c"
            left="#3a3e66"
            right="#2a2e50"
            edge="#ffd43b"
          />
          <polygon
            points={poly(
              p(LOCK.x[1], DOOR_Y - 9, FLOOR + 6),
              p(LOCK.x[1], DOOR_Y + 9, FLOOR + 6),
              p(LOCK.x[1], DOOR_Y + 9, FLOOR + 42),
              p(LOCK.x[1], DOOR_Y - 9, FLOOR + 42),
            )}
            fill="#141729"
            stroke="#ffd43b"
            strokeWidth={1.2}
          />
          <circle
            cx={lockTop[0]}
            cy={lockTop[1] - 4}
            r={4}
            fill="#ffd43b"
            className="st-pulse-amber"
          />
          <text
            x={lockTop[0]}
            y={lockTop[1] - 22}
            textAnchor="middle"
            className="st-label"
            fill="#ffd43b"
          >
            {diagram.proxy}
          </text>

          {/* The airlock checks the role's allowlist */}
          <line
            x1={lockTop[0] + 6}
            y1={lockTop[1] - 6}
            x2={LIST.x}
            y2={LIST.y + LIST.h - 20}
            stroke="#ffd43b"
            strokeOpacity={0.35}
            strokeDasharray="3 4"
          />
          <g filter="url(#ld-lift)">
            <rect
              x={LIST.x}
              y={LIST.y}
              width={LIST.w}
              height={LIST.h}
              rx={14}
              fill="#11182e"
              stroke="#ffd43b"
              strokeOpacity={0.5}
            />
          </g>
          <rect
            className="ld-list-no"
            x={LIST.x}
            y={LIST.y}
            width={LIST.w}
            height={LIST.h}
            rx={14}
            fill="none"
            stroke={RED}
            strokeWidth={2}
          />
          <text x={LIST.x + 16} y={LIST.y + 26} className="st-note" fill="#ffd43b">
            {diagram.allowlist.title}
          </text>
          <rect
            className="ld-row-ok"
            x={LIST.x + 8}
            y={listRow(0) - 14}
            width={LIST.w - 16}
            height={20}
            rx={6}
            fill={GREEN}
            fillOpacity={0.24}
            stroke={GREEN}
            strokeOpacity={0.9}
          />
          {diagram.allowlist.hosts.map((host, i) => (
            <g key={host}>
              <text x={LIST.x + 16} y={listRow(i)} className="st-chip" fill="#d7def5">
                {host}
              </text>
              <text
                x={LIST.x + LIST.w - 18}
                y={listRow(i)}
                textAnchor="end"
                className="st-chip"
                fill={GREEN}
              >
                ✓
              </text>
            </g>
          ))}
          <text x={LIST.x + 16} y={listRow(2)} className="st-chip" fill="#7c86a8">
            {diagram.allowlist.more}
          </text>
          <text x={LIST.x + 16} y={listRow(3) + 4} className="st-chip ld-reject" fill={RED}>
            ✕ {diagram.allowlist.reject}
          </text>
          {[0, 1].map((i) => (
            <rect
              key={i}
              className={`ld-scan-${i}`}
              x={LIST.x + 8}
              y={LIST.y + 36}
              width={LIST.w - 16}
              height={2}
              fill="url(#ld-scanline)"
            />
          ))}

          {/* Outside: the host on the list, and the one that is not */}
          <path d={toAllowed} fill="none" stroke={GREEN} strokeOpacity={0.5} strokeWidth={1.5} />
          <path
            d={toBlocked}
            fill="none"
            stroke={RED}
            strokeOpacity={0.35}
            strokeWidth={1.5}
            strokeDasharray="3 4"
          />
          <text
            x={door[0] + 44}
            y={door[1] + 12}
            textAnchor="middle"
            fill={RED}
            fontSize={13}
            fontWeight={700}
          >
            ✕
          </text>
          <g filter="url(#ld-lift)">
            <rect
              x={ALLOWED_HOST.x}
              y={ALLOWED_HOST.y}
              width={ALLOWED_HOST.w}
              height={ALLOWED_HOST.h}
              rx={13}
              fill="#0f2620"
              stroke={GREEN}
            />
          </g>
          <rect
            className="ld-host-ok"
            x={ALLOWED_HOST.x - 3}
            y={ALLOWED_HOST.y - 3}
            width={ALLOWED_HOST.w + 6}
            height={ALLOWED_HOST.h + 6}
            rx={16}
            fill="none"
            stroke={GREEN}
            strokeWidth={2}
          />
          <text
            x={ALLOWED_HOST.x + ALLOWED_HOST.w / 2}
            y={ALLOWED_HOST.y + 17}
            textAnchor="middle"
            className="st-chip"
            fill="#d7def5"
          >
            ✓ {diagram.allowedHost}
          </text>
          <rect
            x={BLOCKED_HOST.x}
            y={BLOCKED_HOST.y}
            width={BLOCKED_HOST.w}
            height={BLOCKED_HOST.h}
            rx={13}
            fill="#2d1518"
            stroke={RED}
            strokeOpacity={0.6}
          />
          <text
            x={BLOCKED_HOST.x + BLOCKED_HOST.w / 2}
            y={BLOCKED_HOST.y + 17}
            textAnchor="middle"
            className="st-chip"
            fill="#9aa3c2"
            style={{ textDecoration: "line-through" }}
          >
            {diagram.blockedHost}
          </text>
          <g className="ld-motion">
            <Packet d={toAllowed} color={GREEN} go={ALLOWED.gate} hit={ALLOWED.out} />
          </g>

          {/* What the shields stopped, marked where they hit */}
          {ATTEMPTS.map((a, i) => (
            <Tag
              key={a.key}
              at={tagAt(i)}
              text={diagram.blocked[a.key]}
              tone="red"
              className={`ld-tag-${a.key}`}
            />
          ))}

          {/* The proxy's log: new entries push the older ones up */}
          <g>
            <g filter="url(#ld-lift)">
              <rect
                x={LOG.x}
                y={LOG.y}
                width={LOG.w}
                height={LOG.h}
                rx={12}
                fill="#0d1226"
                stroke="#ffffff"
                strokeOpacity={0.12}
              />
            </g>
            <circle
              cx={LOG.x + 20}
              cy={LOG.y + 18}
              r={3.5}
              fill={GREEN}
              className="st-pulse-blue"
            />
            <text x={LOG.x + 32} y={LOG.y + 21} className="st-note" fill="#9aa3c2">
              {diagram.logTitle}
            </text>
            <g clipPath="url(#ld-log-lines)">
              <g className="ld-tail">
                {diagram.log.map((entry, i) => {
                  const allowed = entry.endsWith("allowed");
                  return (
                    <text
                      key={entry}
                      x={LOG.x + 16}
                      y={LOG.y + 78 + i * LINE}
                      className="st-chip"
                      fill="#d7def5"
                    >
                      <tspan fill="#7c86a8">{diagram.logTimes[i]} </tspan>
                      <tspan fill={allowed ? GREEN : RED}>{allowed ? "✓" : "✕"}</tspan> {entry}
                    </text>
                  );
                })}
              </g>
            </g>
            <text x={LOG.x + 16} y={LOG.y + LOG.h - 12} className="st-chip" fill="#7c86a8">
              — {diagram.logCaption}
            </text>
          </g>

          {/* The rail: the five things the loop shows, in order */}
          <rect x={0} y={RAIL.y - 34} width={W} height={H - RAIL.y + 34} fill="url(#ld-dock)" />
          {diagram.rail.map((label, i) => {
            const x = RAIL.x0 + i * (RAIL.w + RAIL.gap);
            return (
              <g key={label}>
                <text x={x} y={RAIL.y} className="st-label" fill="#8f9ac0">
                  {label}
                </text>
                <text
                  x={x}
                  y={RAIL.y}
                  className={`st-label ld-stage-${i}`}
                  fill={i === 3 ? "#a6ecc8" : "#f6b0aa"}
                >
                  {label}
                </text>
                <rect
                  x={x}
                  y={RAIL.y + 9}
                  width={RAIL.w}
                  height={3}
                  rx={1.5}
                  fill="#ffffff"
                  fillOpacity={0.1}
                />
                <rect
                  className={`ld-rail-${i}`}
                  x={x}
                  y={RAIL.y + 9}
                  width={RAIL.w}
                  height={3}
                  rx={1.5}
                  fill={i === 3 ? GREEN : "url(#ld-rail-fill)"}
                />
              </g>
            );
          })}
        </svg>
      </PlayInView>
    </figure>
  );
}
