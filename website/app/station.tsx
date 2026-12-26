import { station } from "@/lib/content";
import { Box, makeIso, onFloor, onWall, path, Pod, PodDefs, poly } from "./iso";

// Fixed star field, so the server and every visitor draw the same sky.
const STARS: [number, number, number][] = [
  [92, 140, 1.2],
  [140, 96, 0.8],
  [196, 58, 1],
  [330, 52, 0.9],
  [372, 120, 1.3],
  [448, 160, 0.8],
  [470, 250, 1.1],
  [62, 250, 0.9],
  [74, 360, 1.2],
  [128, 410, 0.8],
  [452, 330, 0.8],
  [176, 128, 0.7],
  [410, 70, 0.7],
  [56, 196, 0.7],
  [250, 40, 0.8],
  [120, 300, 0.6],
  [300, 150, 0.6],
  [430, 400, 0.7],
];

// ——— The porthole ———
// Everything inside the window is clipped to it; the rim sits on top, the host cards above that.
const CX = 260;
const CY = 250;
const R = 220; // the glass
const RIM = 16; // the frame around it

/** A point on a circle around the window's centre, at `deg` degrees (0 is east, clockwise). */
function around(r: number, deg: number): [number, number] {
  const a = (deg * Math.PI) / 180;
  return [CX + r * Math.cos(a), CY + r * Math.sin(a)];
}

/** An arc along a circle around the window's centre, clockwise from `from` to `to` degrees. */
function arc(r: number, from: number, to: number) {
  const [x1, y1] = around(r, from);
  const [x2, y2] = around(r, to);
  return `M${x1.toFixed(1)} ${y1.toFixed(1)} A${r} ${r} 0 0 1 ${x2.toFixed(1)} ${y2.toFixed(1)}`;
}

// A planet below the station: only its limb shows, at the bottom of the window.
const WORLD = { cx: 260, cy: 900, r: 520 };

// ——— The station, in isometric 3D ———
const ISO = makeIso(212, 200, 1.06);
const { p } = ISO;

// The deck: your machine.
const DECK = { x: [0, 250], y: [0, 150], z: [0, 18] } as const;
const FLOOR = DECK.z[1];

// Pods stand in a row along x; pipes run from each toward the airlock.
const POD_R = 24;
const POD_H = 44;
const POD_Y = 52;
const POD_XS = [46, 118, 190];
const PIPE_Y = 116;

// The airlock, on the deck's front-right corner, its door facing out.
const LOCK = { x: [226, 262], y: [98, 134], z: [FLOOR, 74] } as const;
const DOOR_Y = PIPE_Y;

// Mission control floats above the back of the deck, its beam landing behind the pods.
const SAT = { x: 70, y: 12, z: 124 };

// Lit windows along the hull: on the front wall, and on the right wall before the airlock.
const HULL_LIGHTS = [
  ...[110, 136, 162, 188, 214, 240].map((x) => p(x, DECK.y[1], FLOOR / 2)),
  ...[16, 40, 64, 88].map((y) => p(DECK.x[1], y, FLOOR / 2)),
];

// The hosts outside, as cards that read like the proxy's log.
const ALLOWED = { x: 372, y: 170, w: 148, h: 40 };
const BLOCKED = { x: 372, y: 404, w: 140, h: 40 };

// One 9s loop, shared by every SMIL animation below.
const DUR = "9s";
// The loop waits for the station to boot (globals.css, st-boot): lights on first, then traffic.
const SMIL_BEGIN = "1.8s";
// Ease for a traveling request: accelerate out, glide, settle in. One spline per keyTimes leg.
const EASE = "0.45 0 0.25 1";

function HostCard({
  box,
  host,
  note,
  tone,
  arrive,
}: {
  box: { x: number; y: number; w: number; h: number };
  host: string;
  note: string;
  tone: "green" | "red";
  arrive: string;
}) {
  const green = tone === "green";
  const color = green ? "#5dd39e" : "#f0847c";
  return (
    <g filter="url(#st-lift)">
      <rect
        x={box.x}
        y={box.y}
        width={box.w}
        height={box.h}
        rx={12}
        fill={green ? "#0f2620" : "#2a1619"}
        stroke={color}
        strokeOpacity={green ? 0.9 : 0.6}
      />
      <text
        x={box.x + 14}
        y={box.y + 17}
        className="st-chip"
        fill={green ? "#e7f0ff" : "#9aa3c2"}
        style={green ? undefined : { textDecoration: "line-through" }}
      >
        {host}
      </text>
      <text x={box.x + 14} y={box.y + 31} className="st-mini" fill={color}>
        {note}
      </text>
      {/* The entry lands: the card rings once */}
      <rect
        className="st-motion"
        x={box.x - 3}
        y={box.y - 3}
        width={box.w + 6}
        height={box.h + 6}
        rx={15}
        fill="none"
        stroke={color}
        strokeWidth={2}
        opacity={0}
      >
        <animate
          attributeName="opacity"
          values="0;0;1;0;0"
          keyTimes={arrive}
          dur={DUR}
          begin={SMIL_BEGIN}
          repeatCount="indefinite"
        />
      </rect>
    </g>
  );
}

/**
 * The hero's station, seen through a porthole: your machine as a deck in orbit, one sealed pod
 * per developer, one airlock (the egress proxy) out, mission control (the dashboard) above getting
 * status only. Requests travel on a shared 9s SMIL loop; the layers drift with the pointer
 * (hero-parallax.tsx). Decorative: the label carries the content.
 */
export function Station() {
  const deckFront = p(DECK.x[0] + 8, DECK.y[1], FLOOR - 4);
  const door = {
    a: p(LOCK.x[1], DOOR_Y - 9, FLOOR + 6),
    b: p(LOCK.x[1], DOOR_Y + 9, FLOOR + 6),
    c: p(LOCK.x[1], DOOR_Y + 9, FLOOR + 42),
    d: p(LOCK.x[1], DOOR_Y - 9, FLOOR + 42),
  };
  const doorMid = p(LOCK.x[1], DOOR_Y, FLOOR + 22);
  const frame = {
    a: p(LOCK.x[1], DOOR_Y - 12, FLOOR + 3),
    b: p(LOCK.x[1], DOOR_Y + 12, FLOOR + 3),
    c: p(LOCK.x[1], DOOR_Y + 12, FLOOR + 46),
    d: p(LOCK.x[1], DOOR_Y - 12, FLOOR + 46),
  };
  const lockGlow = p((LOCK.x[0] + LOCK.x[1]) / 2, DOOR_Y, FLOOR + 28);
  const lockLight = p((LOCK.x[0] + LOCK.x[1]) / 2, DOOR_Y, LOCK.z[1]);
  const sat = p(SAT.x, SAT.y, SAT.z);
  const satShadow = p(SAT.x, SAT.y, FLOOR);

  // Out of the airlock door: up to the allowed host's card, down toward the blocked one's.
  const [dx, dy] = doorMid;
  const toAllowed = `M${dx} ${dy} C${dx + 46} ${dy - 8} ${ALLOWED.x + 48} ${ALLOWED.y + 90} ${ALLOWED.x + 40} ${ALLOWED.y + ALLOWED.h}`;
  const toBlocked = `M${dx} ${dy + 8} C${dx + 6} ${dy + 30} ${BLOCKED.x - 2} ${BLOCKED.y - 10} ${BLOCKED.x + 20} ${BLOCKED.y}`;

  // Inside the station: pod → pipe → airlock (drawn under the airlock, so it disappears into it).
  const inside = (x: number) =>
    path(p(x, POD_Y + POD_R, FLOOR), p(x, PIPE_Y, FLOOR), p(LOCK.x[0] + 18, PIPE_Y, FLOOR));

  // Where the planet's limb meets the left of the window: the sun is rising there.
  const sunrise: [number, number] = [
    134,
    WORLD.cy - Math.sqrt(WORLD.r ** 2 - (134 - WORLD.cx) ** 2),
  ];

  return (
    <figure className="px-tilt relative mx-auto w-full max-w-[560px] lg:mx-0 lg:w-[106%] lg:max-w-none xl:w-[124%]">
      <svg
        viewBox="10 12 520 476"
        role="img"
        aria-label={station.summary}
        className="w-full overflow-visible"
      >
        <defs>
          <radialGradient id="st-space" cx="45%" cy="35%" r="70%">
            <stop offset="0%" stopColor="#1f2a5c" />
            <stop offset="65%" stopColor="#111833" />
            <stop offset="100%" stopColor="#0b1020" />
          </radialGradient>
          <linearGradient id="st-moon" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#8f7cff" />
            <stop offset="100%" stopColor="#2878f0" />
          </linearGradient>
          <linearGradient
            id="st-world"
            gradientUnits="userSpaceOnUse"
            x1="0"
            y1="380"
            x2="0"
            y2="480"
          >
            <stop offset="0%" stopColor="#21418f" />
            <stop offset="100%" stopColor="#0b1534" />
          </linearGradient>
          <radialGradient id="st-sun">
            <stop offset="0%" stopColor="#ffffff" stopOpacity={0.9} />
            <stop offset="35%" stopColor="#bcd6ff" stopOpacity={0.35} />
            <stop offset="100%" stopColor="#8fb3f9" stopOpacity={0} />
          </radialGradient>
          <linearGradient id="st-deck" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#3b4a88" />
            <stop offset="100%" stopColor="#222d5a" />
          </linearGradient>
          <linearGradient
            id="st-meteor"
            gradientUnits="userSpaceOnUse"
            x1="60"
            y1="352"
            x2="100"
            y2="340"
          >
            <stop offset="0%" stopColor="#ffffff" stopOpacity={0} />
            <stop offset="100%" stopColor="#ffffff" stopOpacity={0.95} />
          </linearGradient>
          <PodDefs prefix="st" />

          {/* The porthole: a brushed rim, a bevel where it meets the glass, bolts, a vignette */}
          <linearGradient id="st-rim" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#ffffff" />
            <stop offset="45%" stopColor="#e2e7f5" />
            <stop offset="100%" stopColor="#a3aecb" />
          </linearGradient>
          <linearGradient id="st-bevel" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#5b6688" />
            <stop offset="100%" stopColor="#ffffff" />
          </linearGradient>
          <radialGradient id="st-bolt" cx="35%" cy="35%" r="70%">
            <stop offset="0%" stopColor="#ffffff" />
            <stop offset="100%" stopColor="#97a2c2" />
          </radialGradient>
          <radialGradient id="st-vignette">
            <stop offset="72%" stopColor="#05081a" stopOpacity={0} />
            <stop offset="100%" stopColor="#05081a" stopOpacity={0.55} />
          </radialGradient>
          {/* The reflection fades in and out along its arc, from bottom left to top right */}
          <linearGradient
            id="st-glare"
            gradientUnits="userSpaceOnUse"
            x1={around(R - 20, 198)[0]}
            y1={around(R - 20, 198)[1]}
            x2={around(R - 20, 252)[0]}
            y2={around(R - 20, 252)[1]}
          >
            <stop offset="0%" stopColor="#ffffff" stopOpacity={0} />
            <stop offset="50%" stopColor="#ffffff" stopOpacity={0.22} />
            <stop offset="100%" stopColor="#ffffff" stopOpacity={0} />
          </linearGradient>
          <filter id="st-glare-blur" x="-20%" y="-20%" width="140%" height="140%">
            <feGaussianBlur stdDeviation="2.5" />
          </filter>
          {/* Lighting: bloom for everything that emits, graded walls, the sunrise's warm cast */}
          <radialGradient id="st-glow-amber">
            <stop offset="0%" stopColor="#ffd43b" stopOpacity={0.5} />
            <stop offset="100%" stopColor="#ffd43b" stopOpacity={0} />
          </radialGradient>
          <radialGradient id="st-glow-green">
            <stop offset="0%" stopColor="#5dd39e" stopOpacity={0.55} />
            <stop offset="100%" stopColor="#5dd39e" stopOpacity={0} />
          </radialGradient>
          <radialGradient id="st-glow-red">
            <stop offset="0%" stopColor="#f0847c" stopOpacity={0.55} />
            <stop offset="100%" stopColor="#f0847c" stopOpacity={0} />
          </radialGradient>
          <radialGradient id="st-glow-blue">
            <stop offset="0%" stopColor="#8fb3f9" stopOpacity={0.5} />
            <stop offset="100%" stopColor="#8fb3f9" stopOpacity={0} />
          </radialGradient>
          <linearGradient id="st-wall-left" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#252e5a" />
            <stop offset="100%" stopColor="#12183a" />
          </linearGradient>
          <linearGradient id="st-wall-right" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#1a2147" />
            <stop offset="100%" stopColor="#0d122c" />
          </linearGradient>
          <linearGradient id="st-lock-left" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#474d80" />
            <stop offset="100%" stopColor="#2c3157" />
          </linearGradient>
          <linearGradient id="st-lock-right" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#363c6b" />
            <stop offset="100%" stopColor="#21264a" />
          </linearGradient>
          <linearGradient id="st-sheen" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#ffffff" stopOpacity={0.08} />
            <stop offset="55%" stopColor="#ffffff" stopOpacity={0} />
          </linearGradient>
          <radialGradient
            id="st-sun-cast"
            gradientUnits="userSpaceOnUse"
            cx={sunrise[0]}
            cy={sunrise[1]}
            r={330}
          >
            <stop offset="0%" stopColor="#ffb27d" stopOpacity={0.16} />
            <stop offset="45%" stopColor="#ffb27d" stopOpacity={0.06} />
            <stop offset="100%" stopColor="#ffb27d" stopOpacity={0} />
          </radialGradient>
          <linearGradient id="st-panel" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#4f97ff" />
            <stop offset="100%" stopColor="#1d56c0" />
          </linearGradient>
          <clipPath id="st-window">
            <circle cx={CX} cy={CY} r={R} />
          </clipPath>

          <filter id="st-soft" x="-30%" y="-30%" width="160%" height="160%">
            <feGaussianBlur stdDeviation="14" />
          </filter>
          <filter id="st-haze" x="-10%" y="-10%" width="120%" height="120%">
            <feGaussianBlur stdDeviation="5" />
          </filter>
          <filter id="st-lift" x="-20%" y="-30%" width="140%" height="190%">
            <feDropShadow dx="0" dy="6" stdDeviation="6" floodColor="#0b1020" floodOpacity="0.28" />
          </filter>
        </defs>

        {/* The porthole's shadow on the page, and the light it lets out */}
        <circle
          cx={CX + 6}
          cy={CY + 14}
          r={R + RIM}
          fill="#0b1020"
          opacity={0.18}
          filter="url(#st-soft)"
        />
        <circle
          cx={CX}
          cy={CY}
          r={R + RIM + 6}
          fill="none"
          stroke="#2878f0"
          strokeWidth={26}
          opacity={0.1}
          filter="url(#st-soft)"
        />

        {/* Through the glass: deep space, a moon, a planet below */}
        <g clipPath="url(#st-window)">
          <circle cx={CX} cy={CY} r={R} fill="url(#st-space)" />
          <g className="px-far">
            {STARS.map(([x, y, r], i) => (
              <circle
                key={`${x}-${y}`}
                cx={x}
                cy={y}
                r={r}
                fill="#ffffff"
                className={i % 3 === 0 ? "st-twinkle" : undefined}
                style={{ animationDelay: `${(i % 5) * 0.7}s` }}
                opacity={0.7}
              />
            ))}
            <line
              className="st-shoot"
              x1={60}
              y1={352}
              x2={100}
              y2={340}
              stroke="url(#st-meteor)"
              strokeWidth={1.6}
              strokeLinecap="round"
            />
            <circle cx={400} cy={128} r={16} fill="url(#st-moon)" opacity={0.85} />
            <ellipse
              cx={400}
              cy={128}
              rx={26}
              ry={6}
              fill="none"
              stroke="#b9adff"
              strokeOpacity={0.5}
            />

            <circle cx={WORLD.cx} cy={WORLD.cy} r={WORLD.r} fill="url(#st-world)" />
            <circle
              cx={WORLD.cx}
              cy={WORLD.cy}
              r={WORLD.r - 14}
              fill="none"
              stroke="#ffffff"
              strokeOpacity={0.06}
              strokeWidth={7}
              strokeDasharray="70 30 140 60"
            />
            <circle
              cx={WORLD.cx}
              cy={WORLD.cy}
              r={WORLD.r + 5}
              fill="none"
              stroke="#4f8ff7"
              strokeOpacity={0.45}
              strokeWidth={10}
              filter="url(#st-haze)"
            />
            <circle
              cx={WORLD.cx}
              cy={WORLD.cy}
              r={WORLD.r}
              fill="none"
              stroke="#9cc6ff"
              strokeOpacity={0.9}
              strokeWidth={1.5}
            />
            <circle cx={sunrise[0]} cy={sunrise[1]} r={30} fill="url(#st-sun)" />
            <ellipse
              cx={sunrise[0]}
              cy={sunrise[1]}
              rx={58}
              ry={1.4}
              fill="#ffffff"
              opacity={0.45}
            />
          </g>
          {/* The sunrise's warm cast over everything behind the glass */}
          <circle cx={CX} cy={CY} r={R} fill="url(#st-sun-cast)" />
        </g>

        {/* The station */}
        <g className="px-mid">
          <g className="st-float">
            {/* The deck: your machine. The planet lights it faintly from below. */}
            <ellipse
              cx={p(DECK.x[1] / 2, DECK.y[1], DECK.z[0])[0]}
              cy={p(DECK.x[1] / 2, DECK.y[1], DECK.z[0])[1] + 8}
              rx={130}
              ry={28}
              fill="url(#st-glow-blue)"
              opacity={0.45}
            />
            <Box
              p={p}
              x={[DECK.x[0], DECK.x[1]]}
              y={[DECK.y[0], DECK.y[1]]}
              z={[DECK.z[0], DECK.z[1]]}
              top="url(#st-deck)"
              left="url(#st-wall-left)"
              right="url(#st-wall-right)"
              edge="rgba(143,179,249,0.3)"
            />
            {/* A sheen across the plates; the sunrise catches the front edge; planetshine on the keel */}
            <polygon
              points={poly(
                p(DECK.x[0], DECK.y[0], FLOOR),
                p(DECK.x[1], DECK.y[0], FLOOR),
                p(DECK.x[1], DECK.y[1], FLOOR),
                p(DECK.x[0], DECK.y[1], FLOOR),
              )}
              fill="url(#st-sheen)"
              pointerEvents="none"
            />
            <path
              d={path(p(DECK.x[0], DECK.y[1], FLOOR), p(DECK.x[1], DECK.y[1], FLOOR))}
              fill="none"
              stroke="#ffbd91"
              strokeOpacity={0.5}
              strokeWidth={1.3}
              strokeLinecap="round"
            />
            <path
              d={path(
                p(DECK.x[0], DECK.y[1], DECK.z[0]),
                p(DECK.x[1], DECK.y[1], DECK.z[0]),
                p(DECK.x[1], DECK.y[0], DECK.z[0]),
              )}
              fill="none"
              stroke="#5d9bf5"
              strokeOpacity={0.4}
              strokeWidth={1.2}
              strokeLinecap="round"
            />
            {/* Seams between the deck's plates */}
            <g stroke="#ffffff" strokeOpacity={0.07}>
              {[82, 154].map((x) => (
                <line
                  key={x}
                  x1={p(x, 0, FLOOR)[0]}
                  y1={p(x, 0, FLOOR)[1]}
                  x2={p(x, DECK.y[1], FLOOR)[0]}
                  y2={p(x, DECK.y[1], FLOOR)[1]}
                />
              ))}
            </g>
            <text transform={onWall(deckFront)} className="st-note" fill="#8fb3f9">
              {station.machine}
            </text>
            {HULL_LIGHTS.map(([x, y], i) => (
              <g key={`${x}-${y}`} className="st-light" style={{ animationDelay: `${i * 0.22}s` }}>
                <circle cx={x} cy={y} r={6} fill="url(#st-glow-amber)" />
                <circle cx={x} cy={y} r={1.8} fill="#ffe08a" />
              </g>
            ))}

            {/* Pipes: every pod's only way out leads to the airlock */}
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
              <path d={path(p(POD_XS[0], PIPE_Y, FLOOR), p(LOCK.x[0] + 4, PIPE_Y, FLOOR))} />
            </g>
            <text
              transform={onFloor(p(88, 146, FLOOR))}
              className="st-label"
              fill="#ffd43b"
              opacity={0.85}
            >
              {station.airlock}
            </text>

            {/* Mission control's shadow, under everything that stands */}
            <ellipse
              cx={satShadow[0]}
              cy={satShadow[1]}
              rx={34}
              ry={14}
              fill="#05081a"
              opacity={0.35}
            />

            {/* Requests inside: ana's and ben's travel the pipe into the airlock */}
            <g className="st-motion">
              <g opacity={0}>
                <animateMotion
                  path={inside(POD_XS[0])}
                  dur={DUR}
                  begin={SMIL_BEGIN}
                  repeatCount="indefinite"
                  calcMode="spline"
                  keyPoints="0;1;1"
                  keyTimes="0;0.2;1"
                  keySplines={`${EASE};0 0 1 1`}
                />
                <animate
                  attributeName="opacity"
                  values="0;1;1;0;0"
                  keyTimes="0;0.02;0.19;0.2;1"
                  dur={DUR}
                  begin={SMIL_BEGIN}
                  repeatCount="indefinite"
                />
                <circle r={11} fill="url(#st-glow-green)" />
                <circle r={4.5} fill="#5dd39e" />
              </g>
              {/* Ben's request accelerates into the door, squashes against it, recoils and dies */}
              <g opacity={0}>
                <animateMotion
                  path={inside(POD_XS[1])}
                  dur={DUR}
                  begin={SMIL_BEGIN}
                  repeatCount="indefinite"
                  calcMode="spline"
                  keyPoints="0;0;1;0.955;0.955"
                  keyTimes="0;0.42;0.575;0.605;1"
                  keySplines="0 0 1 1;0.42 0 1 1;0 0 0.58 1;0 0 1 1"
                />
                <animate
                  attributeName="opacity"
                  values="0;0;1;1;0;0"
                  keyTimes="0;0.42;0.44;0.6;0.62;1"
                  dur={DUR}
                  begin={SMIL_BEGIN}
                  repeatCount="indefinite"
                />
                <g>
                  <animateTransform
                    attributeName="transform"
                    type="scale"
                    values="1 1;1 1;1.45 0.62;1 1;1 1"
                    keyTimes="0;0.555;0.578;0.61;1"
                    dur={DUR}
                    begin={SMIL_BEGIN}
                    repeatCount="indefinite"
                  />
                  <circle r={11} fill="url(#st-glow-red)" />
                  <circle r={4.5} fill="#f0847c" />
                </g>
              </g>
            </g>

            {/* Mission control's beam: settings down, status up, never inside. Behind the pods. */}
            <line
              x1={satShadow[0]}
              y1={satShadow[1]}
              x2={sat[0]}
              y2={sat[1] + 12}
              stroke="#8fb3f9"
              strokeOpacity={0.5}
              strokeDasharray="3 4"
            />
            <g opacity={0} className="st-motion">
              <animateMotion
                path={`M${satShadow[0]} ${satShadow[1]} L${sat[0]} ${sat[1] + 12}`}
                dur={DUR}
                begin={SMIL_BEGIN}
                repeatCount="indefinite"
                calcMode="spline"
                keyPoints="0;0;1;1"
                keyTimes="0;0.74;0.9;1"
                keySplines={`0 0 1 1;${EASE};0 0 1 1`}
              />
              <animate
                attributeName="opacity"
                values="0;0;1;1;0;0"
                keyTimes="0;0.74;0.76;0.88;0.92;1"
                dur={DUR}
                begin={SMIL_BEGIN}
                repeatCount="indefinite"
              />
              <circle r={8} fill="url(#st-glow-blue)" />
              <circle r={3.5} fill="#8fb3f9" />
            </g>

            {/* Pods, back to front. Ana's agent lights up when its request gets through;
                ben's, when its request is stopped. */}
            {station.pods.map((name, i) => (
              <Pod
                key={name}
                iso={ISO}
                prefix="st"
                x={POD_XS[i]}
                y={POD_Y}
                floor={FLOOR}
                r={POD_R}
                h={POD_H}
                tip={i === 1 ? "#f0847c" : "#ffd43b"}
                signal={
                  i === 0
                    ? {
                        color: "#5dd39e",
                        values: "0;0;1;0;0",
                        keyTimes: "0;0.33;0.35;0.46;1",
                        dur: DUR,
                        begin: SMIL_BEGIN,
                        className: "st-motion",
                      }
                    : i === 1
                      ? {
                          color: "#f0847c",
                          values: "0;0;1;0;0",
                          keyTimes: "0;0.57;0.59;0.7;1",
                          dur: DUR,
                          begin: SMIL_BEGIN,
                          className: "st-motion",
                        }
                      : undefined
                }
              />
            ))}

            {/* Names, painted on the deck in front of each pod */}
            {station.pods.map((name, i) => (
              <text
                key={name}
                transform={onFloor(p(POD_XS[i] - 8, POD_Y + POD_R + 14, FLOOR))}
                className="st-label"
                fill="#d7def5"
              >
                {name}
              </text>
            ))}

            {/* The airlock: the egress proxy. It flashes green as a request passes, red as one is stopped. */}
            {/* Lights snap on and decay slowly, the way lamps do */}
            <circle cx={lockGlow[0]} cy={lockGlow[1]} r={40} fill="#5dd39e" opacity={0}>
              <animate
                attributeName="opacity"
                values="0;0;0.3;0;0"
                keyTimes="0;0.19;0.205;0.32;1"
                dur={DUR}
                begin={SMIL_BEGIN}
                repeatCount="indefinite"
              />
            </circle>
            <circle cx={lockGlow[0]} cy={lockGlow[1]} r={40} fill="#f0847c" opacity={0}>
              <animate
                attributeName="opacity"
                values="0;0;0.4;0;0"
                keyTimes="0;0.57;0.585;0.7;1"
                dur={DUR}
                begin={SMIL_BEGIN}
                repeatCount="indefinite"
              />
            </circle>
            <ellipse
              cx={p((LOCK.x[0] + LOCK.x[1]) / 2, (LOCK.y[0] + LOCK.y[1]) / 2, FLOOR)[0] + 4}
              cy={p((LOCK.x[0] + LOCK.x[1]) / 2, (LOCK.y[0] + LOCK.y[1]) / 2, FLOOR)[1] + 3}
              rx={32}
              ry={13}
              fill="#05081a"
              opacity={0.4}
            />
            <Box
              p={p}
              x={[LOCK.x[0], LOCK.x[1]]}
              y={[LOCK.y[0], LOCK.y[1]]}
              z={[LOCK.z[0], LOCK.z[1]]}
              top="#5a5f8c"
              left="url(#st-lock-left)"
              right="url(#st-lock-right)"
              edge="rgba(255,255,255,0.12)"
            />
            {/* The door: recessed in a bolted frame, its seam the light that grants or refuses */}
            <polygon
              points={poly(frame.a, frame.b, frame.c, frame.d)}
              fill="#1c2142"
              stroke="#8b93c9"
              strokeOpacity={0.35}
            />
            <polygon
              points={poly(door.a, door.b, door.c, door.d)}
              fill="#0e1126"
              stroke="#2c3157"
            />
            {[frame.a, frame.b, frame.c, frame.d].map(([x, y], i) => (
              <circle key={i} cx={x} cy={y} r={1.1} fill="#97a2c2" />
            ))}
            <line
              x1={(door.a[0] + door.b[0]) / 2}
              y1={(door.a[1] + door.b[1]) / 2}
              x2={(door.c[0] + door.d[0]) / 2}
              y2={(door.c[1] + door.d[1]) / 2}
              stroke="#ffd43b"
              strokeOpacity={0.5}
              strokeWidth={1.6}
            />
            <g className="st-motion">
              <line
                x1={(door.a[0] + door.b[0]) / 2}
                y1={(door.a[1] + door.b[1]) / 2}
                x2={(door.c[0] + door.d[0]) / 2}
                y2={(door.c[1] + door.d[1]) / 2}
                stroke="#5dd39e"
                strokeWidth={2.2}
                opacity={0}
              >
                <animate
                  attributeName="opacity"
                  values="0;0;1;0;0"
                  keyTimes="0;0.19;0.205;0.32;1"
                  dur={DUR}
                  begin={SMIL_BEGIN}
                  repeatCount="indefinite"
                />
              </line>
              <line
                x1={(door.a[0] + door.b[0]) / 2}
                y1={(door.a[1] + door.b[1]) / 2}
                x2={(door.c[0] + door.d[0]) / 2}
                y2={(door.c[1] + door.d[1]) / 2}
                stroke="#f0847c"
                strokeWidth={2.2}
                opacity={0}
              >
                <animate
                  attributeName="opacity"
                  values="0;0;1;0;0"
                  keyTimes="0;0.57;0.585;0.7;1"
                  dur={DUR}
                  begin={SMIL_BEGIN}
                  repeatCount="indefinite"
                />
              </line>
            </g>
            {/* Hazard chevrons over the door, and its scanner */}
            {[0, 1, 2, 3].map((k) => {
              const [sx, sy] = p(LOCK.x[1], DOOR_Y - 7.5 + k * 5, FLOOR + 56);
              return (
                <line
                  key={k}
                  x1={sx}
                  y1={sy}
                  x2={sx + 3.2}
                  y2={sy + 4.2}
                  stroke="#ffd43b"
                  strokeOpacity={0.65}
                  strokeWidth={1.8}
                  strokeLinecap="round"
                />
              );
            })}
            <circle
              cx={p(LOCK.x[1], DOOR_Y, FLOOR + 49)[0]}
              cy={p(LOCK.x[1], DOOR_Y, FLOOR + 49)[1]}
              r={1.6}
              fill="#ffd43b"
              opacity={0.9}
            />
            <g className="st-pulse-amber">
              <circle cx={lockLight[0]} cy={lockLight[1] - 4} r={13} fill="url(#st-glow-amber)" />
              <circle cx={lockLight[0]} cy={lockLight[1] - 4} r={4} fill="#ffd43b" />
            </g>

            {/* Mission control */}
            <circle cx={sat[0]} cy={sat[1]} r={48} fill="url(#st-glow-blue)" opacity={0.35} />
            <polygon
              points={poly(
                p(SAT.x - 64, SAT.y - 8, SAT.z),
                p(SAT.x - 16, SAT.y - 8, SAT.z),
                p(SAT.x - 16, SAT.y + 8, SAT.z),
                p(SAT.x - 64, SAT.y + 8, SAT.z),
              )}
              fill="url(#st-panel)"
              stroke="#8fb3f9"
              strokeOpacity={0.6}
            />
            <polygon
              points={poly(
                p(SAT.x + 16, SAT.y - 8, SAT.z),
                p(SAT.x + 64, SAT.y - 8, SAT.z),
                p(SAT.x + 64, SAT.y + 8, SAT.z),
                p(SAT.x + 16, SAT.y + 8, SAT.z),
              )}
              fill="url(#st-panel)"
              stroke="#8fb3f9"
              strokeOpacity={0.6}
            />
            <Box
              p={p}
              x={[SAT.x - 12, SAT.x + 12]}
              y={[SAT.y - 12, SAT.y + 12]}
              z={[SAT.z - 10, SAT.z + 10]}
              top="#4c5a99"
              left="#2f3a6e"
              right="#222b55"
              edge="#8fb3f9"
            />
            <circle cx={sat[0]} cy={sat[1] - 10} r={3.5} fill="#8fb3f9" className="st-pulse-blue" />
            <text
              x={sat[0]}
              y={sat[1] - 50}
              textAnchor="middle"
              className="st-label"
              fill="#d7def5"
            >
              {station.mission}
            </text>
            <text x={sat[0]} y={sat[1] - 38} textAnchor="middle" className="st-note" fill="#7c86a8">
              {station.missionNote}
            </text>
          </g>

          {/* Out of the airlock: one host allowed, one blocked */}
          <path d={toAllowed} fill="none" stroke="#5dd39e" strokeOpacity={0.5} strokeWidth={1.5} />
          <path
            d={toBlocked}
            fill="none"
            stroke="#f0847c"
            strokeOpacity={0.4}
            strokeWidth={1.5}
            strokeDasharray="3 4"
          />
          <text
            x={dx + 14}
            y={dy + 40}
            textAnchor="middle"
            fill="#f0847c"
            fontSize={12}
            fontWeight={700}
          >
            ✕
          </text>
          <g opacity={0} className="st-motion">
            <animateMotion
              path={toAllowed}
              dur={DUR}
              begin={SMIL_BEGIN}
              repeatCount="indefinite"
              calcMode="spline"
              keyPoints="0;0;1;1"
              keyTimes="0;0.22;0.34;1"
              keySplines={`0 0 1 1;${EASE};0 0 1 1`}
            />
            <animate
              attributeName="opacity"
              values="0;0;1;1;0;0"
              keyTimes="0;0.22;0.23;0.33;0.36;1"
              dur={DUR}
              begin={SMIL_BEGIN}
              repeatCount="indefinite"
            />
            <circle r={11} fill="url(#st-glow-green)" />
            <circle r={4.5} fill="#5dd39e" />
          </g>
        </g>

        {/* The glass: darker towards the rim, a reflection across the top left */}
        <g clipPath="url(#st-window)" pointerEvents="none">
          <circle cx={CX} cy={CY} r={R} fill="url(#st-vignette)" />
          <path
            d={arc(R - 20, 198, 252)}
            fill="none"
            stroke="url(#st-glare)"
            strokeWidth={12}
            strokeLinecap="round"
            filter="url(#st-glare-blur)"
          />
          <path
            d={arc(R - 36, 212, 234)}
            fill="none"
            stroke="url(#st-glare)"
            strokeWidth={3}
            strokeLinecap="round"
          />
        </g>

        {/* The rim */}
        <circle
          cx={CX}
          cy={CY}
          r={R + RIM / 2}
          fill="none"
          stroke="url(#st-rim)"
          strokeWidth={RIM}
        />
        <circle cx={CX} cy={CY} r={R + RIM} fill="none" stroke="#0b1020" strokeOpacity={0.12} />
        <circle
          cx={CX}
          cy={CY}
          r={R + 0.75}
          fill="none"
          stroke="url(#st-bevel)"
          strokeWidth={1.5}
        />
        <path
          d={arc(R + RIM / 2 + 3, 196, 254)}
          fill="none"
          stroke="#ffffff"
          strokeWidth={2}
          strokeLinecap="round"
        />
        {Array.from({ length: 12 }, (_, i) => around(R + RIM / 2, i * 30)).map(([x, y]) => (
          <circle
            key={`${x.toFixed(1)}-${y.toFixed(1)}`}
            cx={x}
            cy={y}
            r={3}
            fill="url(#st-bolt)"
            stroke="#8792b3"
            strokeWidth={0.6}
          />
        ))}

        {/* The hosts, outside: each one reads like the proxy's log */}
        <g className="px-mid">
          <g className="st-chip-float">
            <HostCard
              box={ALLOWED}
              host={station.allowedHost}
              note={station.allowedNote}
              tone="green"
              arrive="0;0.33;0.35;0.44;1"
            />
          </g>
          <HostCard
            box={BLOCKED}
            host={station.blockedHost}
            note={station.blockedNote}
            tone="red"
            arrive="0;0.58;0.6;0.69;1"
          />
        </g>
      </svg>
    </figure>
  );
}
