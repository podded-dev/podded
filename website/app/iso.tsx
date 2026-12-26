// ——— Isometric drawing, shared by the site's station illustrations ———
// World x runs down-right, y down-left, z up. One world unit is k screen units.

export type Pt = [number, number];
export type Project = (x: number, y: number, z: number) => Pt;

const COS = 0.866;
const SIN = 0.5;

export function makeIso(ox: number, oy: number, k: number) {
  const p: Project = (x, y, z) => [ox + (x - y) * COS * k, oy + (x + y) * SIN * k - z * k];
  // A circle of radius r on the floor projects to an ellipse of these half-axes.
  return { p, k, rx: (r: number) => 1.2247 * k * r, ry: (r: number) => 0.7071 * k * r };
}

export type Iso = ReturnType<typeof makeIso>;

export function poly(...points: Pt[]) {
  return points.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
}

export function path(...points: Pt[]) {
  return points.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`).join(" ");
}

// Text laid on a face: along the x axis, upright (a wall facing front-left) or flat (the floor).
export const onWall = ([x, y]: Pt) => `matrix(${COS} ${SIN} 0 1 ${x} ${y})`;
export const onFloor = ([x, y]: Pt) => `matrix(${COS} ${SIN} ${-COS} ${SIN} ${x} ${y})`;

export function Box({
  p,
  x: [x0, x1],
  y: [y0, y1],
  z: [z0, z1],
  top,
  left,
  right,
  edge,
}: {
  p: Project;
  x: readonly [number, number];
  y: readonly [number, number];
  z: readonly [number, number];
  top: string;
  left: string;
  right: string;
  edge?: string;
}) {
  const stroke = edge ?? "rgba(255,255,255,0.08)";
  return (
    <g stroke={stroke} strokeWidth={1} strokeLinejoin="round">
      <polygon
        points={poly(p(x0, y1, z1), p(x1, y1, z1), p(x1, y1, z0), p(x0, y1, z0))}
        fill={left}
      />
      <polygon
        points={poly(p(x1, y0, z1), p(x1, y1, z1), p(x1, y1, z0), p(x1, y0, z0))}
        fill={right}
      />
      <polygon
        points={poly(p(x0, y0, z1), p(x1, y0, z1), p(x1, y1, z1), p(x0, y1, z1))}
        fill={top}
      />
    </g>
  );
}

/** Gradients a Pod needs, under ids starting with `prefix`. Render once inside the svg's defs. */
export function PodDefs({ prefix }: { prefix: string }) {
  return (
    <>
      <linearGradient id={`${prefix}-cyl`} x1="0" y1="0" x2="1" y2="0">
        <stop offset="0%" stopColor="#4b5ca3" />
        <stop offset="45%" stopColor="#2b3670" />
        <stop offset="100%" stopColor="#161d3d" />
      </linearGradient>
      <radialGradient id={`${prefix}-glass`} cx="35%" cy="30%" r="80%">
        <stop offset="0%" stopColor="#b9d0ff" stopOpacity={0.35} />
        <stop offset="100%" stopColor="#8fb3f9" stopOpacity={0.08} />
      </radialGradient>
      {/* The collar that seals glass to base: brushed metal, like the porthole's rim */}
      <linearGradient id={`${prefix}-collar`} x1="0" y1="0" x2="1" y2="0">
        <stop offset="0%" stopColor="#e8edfa" />
        <stop offset="45%" stopColor="#97a2c4" />
        <stop offset="100%" stopColor="#4a5578" />
      </linearGradient>
    </>
  );
}

/** A flash of the robot's antenna and eyes, on a SMIL loop: "the agent reacts". */
export type Signal = {
  color: string;
  values: string;
  keyTimes: string;
  dur: string;
  /** Delays the loop's start, for scenes whose traffic waits for a boot. */
  begin?: string;
  className?: string;
};

/**
 * A pod: a bell jar — a tall glass dome sealed by a bolted collar onto a short machined base —
 * with a robot (the AI agent) visibly contained inside, and a port where the pipe out docks.
 */
export function Pod({
  iso,
  prefix,
  x,
  y,
  floor,
  r,
  h,
  tip,
  signal,
}: {
  iso: Iso;
  prefix: string;
  x: number;
  y: number;
  floor: number;
  r: number;
  h: number;
  tip: string;
  signal?: Signal | Signal[];
}) {
  const [bx, by] = iso.p(x, y, floor);
  // The base keeps a third of the old height; the glass takes the rest of the silhouette.
  const [, ty] = iso.p(x, y, floor + h * 0.32);
  const rx = iso.rx(r);
  const ry = iso.ry(r);
  const dome = h * 1.18;
  return (
    <g>
      {/* Shadow on the deck */}
      <ellipse cx={bx + 4} cy={by + 3} rx={rx + 4} ry={ry + 2} fill="#05081a" opacity={0.45} />
      {/* Base */}
      <path
        d={`M${bx - rx} ${ty} L${bx - rx} ${by} A${rx} ${ry} 0 0 0 ${bx + rx} ${by} L${bx + rx} ${ty} Z`}
        fill={`url(#${prefix}-cyl)`}
        stroke="rgba(255,255,255,0.08)"
      />
      <ellipse cx={bx} cy={ty} rx={rx} ry={ry} fill="#34417a" stroke="#5a6bb0" />
      {/* The port the pipe out docks into, and a running light */}
      <rect
        x={bx - 7}
        y={(by + ty) / 2 + 1}
        width={14}
        height={5}
        rx={2.5}
        fill="#0c1128"
        stroke="#8fb3f9"
        strokeOpacity={0.35}
      />
      <circle cx={bx + rx * 0.62} cy={(by + ty) / 2 + 2} r={1.5} fill="#5dd39e" opacity={0.9} />
      {/* The agent's console, glowing with its work */}
      <rect
        x={bx - 8}
        y={ty + 1}
        width={16}
        height={5}
        rx={2}
        fill="#0c1128"
        stroke="#8fb3f9"
        strokeOpacity={0.4}
      />
      <line
        x1={bx - 5}
        y1={ty + 2.8}
        x2={bx + 1}
        y2={ty + 2.8}
        stroke="#5dd39e"
        strokeWidth={1}
        strokeLinecap="round"
        opacity={0.9}
      />
      <line
        x1={bx - 5}
        y1={ty + 4.4}
        x2={bx + 4}
        y2={ty + 4.4}
        stroke="#8fb3f9"
        strokeWidth={1}
        strokeLinecap="round"
        opacity={0.7}
      />
      {/* Robot under the glass, at work: visor lit by the console, arms on it */}
      <g className="st-bob">
        <line x1={bx} y1={ty - 17} x2={bx} y2={ty - 24} stroke="#e7f0ff" strokeWidth={1.4} />
        <circle cx={bx} cy={ty - 25.5} r={2.3} fill={tip} />
        <rect x={bx - 10} y={ty - 18} width={20} height={15} rx={5} fill="#e7f0ff" />
        <rect x={bx - 7.5} y={ty - 14.5} width={15} height={8} rx={3.5} fill="#10163a" />
        <circle cx={bx - 4.2} cy={ty - 10.5} r={3.2} fill="#7fd8ff" opacity={0.2} />
        <circle cx={bx + 4.2} cy={ty - 10.5} r={3.2} fill="#7fd8ff" opacity={0.2} />
        <circle cx={bx - 4.2} cy={ty - 10.5} r={1.8} fill="#7fd8ff" />
        <circle cx={bx + 4.2} cy={ty - 10.5} r={1.8} fill="#7fd8ff" />
        <ellipse cx={bx} cy={ty - 3.5} rx={8} ry={3.5} fill="#7fd8ff" opacity={0.08} />
        <line
          x1={bx - 9.5}
          y1={ty - 7}
          x2={bx - 5}
          y2={ty - 1.5}
          stroke="#e7f0ff"
          strokeWidth={2.4}
          strokeLinecap="round"
        />
        <line
          x1={bx + 9.5}
          y1={ty - 7}
          x2={bx + 5}
          y2={ty - 1.5}
          stroke="#e7f0ff"
          strokeWidth={2.4}
          strokeLinecap="round"
        />
        {(Array.isArray(signal) ? signal : signal ? [signal] : []).map((sig) => (
          <g key={sig.keyTimes} className={sig.className} opacity={0} fill={sig.color}>
            <circle cx={bx} cy={ty - 25.5} r={3.4} />
            <circle cx={bx - 4.2} cy={ty - 10.5} r={2.3} />
            <circle cx={bx + 4.2} cy={ty - 10.5} r={2.3} />
            <animate
              attributeName="opacity"
              values={sig.values}
              keyTimes={sig.keyTimes}
              dur={sig.dur}
              begin={sig.begin}
              repeatCount="indefinite"
            />
          </g>
        ))}
      </g>
      {/* Glass dome */}
      <path
        d={`M${bx - rx} ${ty} A${rx} ${dome} 0 0 1 ${bx + rx} ${ty} A${rx} ${ry} 0 0 1 ${bx - rx} ${ty} Z`}
        fill={`url(#${prefix}-glass)`}
        stroke="#8fb3f9"
        strokeOpacity={0.7}
      />
      <path
        d={`M${bx - rx * 0.62} ${ty - dome * 0.42} A${rx * 0.72} ${dome * 0.55} 0 0 1 ${bx - rx * 0.08} ${ty - dome * 0.72}`}
        fill="none"
        stroke="#ffffff"
        strokeOpacity={0.55}
        strokeWidth={1.6}
        strokeLinecap="round"
      />
      {/* The planet's blue, caught low on the glass */}
      <path
        d={`M${bx + rx * 0.3} ${ty + ry * 0.72} A${rx * 0.8} ${ry * 0.8} 0 0 0 ${bx + rx * 0.86} ${ty + ry * 0.16}`}
        fill="none"
        stroke="#5d9bf5"
        strokeOpacity={0.35}
        strokeWidth={1.3}
        strokeLinecap="round"
      />
      {/* The collar that seals the jar, bolted like the porthole */}
      <ellipse
        cx={bx}
        cy={ty}
        rx={rx + 1}
        ry={ry + 0.8}
        fill="none"
        stroke={`url(#${prefix}-collar)`}
        strokeWidth={3}
      />
      {[25, 65, 90, 115, 155].map((deg) => {
        const a = (deg * Math.PI) / 180;
        return (
          <circle
            key={deg}
            cx={bx + (rx + 1) * Math.cos(a)}
            cy={ty + (ry + 0.8) * Math.sin(a)}
            r={1.2}
            fill="#dde4f5"
          />
        );
      })}
    </g>
  );
}
