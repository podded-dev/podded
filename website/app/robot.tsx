// ——— The robot in its dome ———
// The site's one character: an AI coding agent, and the pod it is sealed in. Drawn once here, for the
// hero's scene, the laptop and pod comparison, and the closing panel. Decorative wherever it is used:
// the words beside it carry the content. Its motion is in globals.css ("The robot").

export type Mood = "calm" | "surprised" | "asleep";

/** The colours the robot and the dome are shaded with. `id` keeps two drawings on a page apart. */
export function RobotDefs({ id }: { id: string }) {
  return (
    <defs>
      <radialGradient id={`${id}-inside`} cx=".5" cy=".75" r=".75">
        <stop offset="0" stopColor="#5b82e6" />
        <stop offset=".5" stopColor="#2b4490" />
        <stop offset="1" stopColor="#17234f" />
      </radialGradient>
      <linearGradient id={`${id}-glass`} x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stopColor="#fff" stopOpacity=".5" />
        <stop offset=".35" stopColor="#fff" stopOpacity=".06" />
        <stop offset="1" stopColor="#a9c2ff" stopOpacity=".2" />
      </linearGradient>
      <linearGradient id={`${id}-metal`} x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor="#f2f5ff" />
        <stop offset=".4" stopColor="#a9b5d6" />
        <stop offset="1" stopColor="#4a5681" />
      </linearGradient>
      <linearGradient id={`${id}-body`} x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stopColor="#fff" />
        <stop offset="1" stopColor="#b4c1e4" />
      </linearGradient>
      <clipPath id={`${id}-dome`}>
        <path d={DOME} />
      </clipPath>
    </defs>
  );
}

const DOME = "M92 470V262a188 214 0 0 1 376 0v208z";

/** The robot at its laptop, in the dome's coordinates: 146 to 414 across, 96 to 470 down. */
export function Robot({ id, mood = "calm" }: { id: string; mood?: Mood }) {
  return (
    <>
      <g className="rb-bob">
        <path d="M280 150v-34" stroke="#cdd8f6" strokeWidth="7" />
        <circle cx="280" cy="108" r="12" className="rb-lamp" />
        <rect x="246" y="304" width="68" height="26" fill="#7f8db8" />
        <path
          d="M196 420v-52a48 48 0 0 1 48-48h72a48 48 0 0 1 48 48v52z"
          fill={`url(#${id}-body)`}
        />
        <path d="M316 320a48 48 0 0 1 48 48v52h-46z" fill="#8d9cc8" opacity=".55" />
        <rect x="164" y="148" width="232" height="164" rx="62" fill={`url(#${id}-body)`} />
        <path
          d="M334 148a62 62 0 0 1 62 62v40a62 62 0 0 1-62 62h-24c40-30 52-110 24-164z"
          fill="#8d9cc8"
          opacity=".45"
        />
        <rect x="146" y="204" width="24" height="54" rx="12" fill="#8c9ac4" />
        <rect x="390" y="204" width="24" height="54" rx="12" fill="#66749f" />
        <rect x="186" y="176" width="188" height="108" rx="44" fill="#0b1228" />
        <g className="rb-eyes" fill="#9fd0ff">
          {mood === "asleep" ? (
            <path
              d="M222 220q16 12 32 0M306 220q16 12 32 0M272 258h16"
              fill="none"
              stroke="#9fd0ff"
              strokeWidth="6"
              strokeLinecap="round"
            />
          ) : (
            <>
              <rect className="rb-lid" x="222" y="200" width="32" height="42" rx="16" />
              <rect className="rb-lid" x="306" y="200" width="32" height="42" rx="16" />
              {mood === "surprised" ? (
                <ellipse cx="280" cy="260" rx="8" ry="7" />
              ) : (
                <path
                  d="M264 256q16 13 32 0"
                  fill="none"
                  stroke="#9fd0ff"
                  strokeWidth="5"
                  strokeLinecap="round"
                />
              )}
            </>
          )}
        </g>
        <path
          d="M212 188q30-10 70-8"
          stroke="#fff"
          strokeWidth="5"
          strokeLinecap="round"
          fill="none"
          opacity=".25"
        />
      </g>
      {mood === "asleep" ? (
        <g
          fill="none"
          stroke="#dbe6ff"
          strokeWidth="6"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path className="rb-z" d="M336 126h16l-16 18h16" />
          <path className="rb-z rb-z-late" d="M356 88h21l-21 24h21" />
        </g>
      ) : null}
      <g fill="none" strokeWidth="24" strokeLinecap="round">
        <path className="rb-arm" d="M196 356q-30 34 22 74" stroke="#c9d4f0" />
        <path className="rb-arm rb-arm-right" d="M364 356q30 34-22 74" stroke="#94a2cc" />
      </g>
      <path d="M188 470l14-62h156l14 62z" fill="#27355f" />
      <path d="M202 408h156l2 8H200z" fill="#8fb4ff" />
      <circle cx="280" cy="440" r="9" fill="#ffc24b" />
    </>
  );
}

/**
 * A pod: the robot sealed under glass, on a base that carries the pod's name. `lights` replaces the
 * ring's bolts with one lamp each, lit or not; `delay` holds back their change, in milliseconds.
 */
export function Dome({
  id,
  name,
  mood,
  lights,
  delay = 0,
}: {
  id: string;
  name: string;
  mood?: Mood;
  lights?: readonly boolean[];
  delay?: number;
}) {
  return (
    <>
      <path d={DOME} fill={`url(#${id}-inside)`} />
      <g clipPath={`url(#${id}-dome)`}>
        <path d="M92 420h376v60H92z" fill="#1a2856" />
        <Robot id={id} mood={mood} />
      </g>
      <path d={DOME} fill={`url(#${id}-glass)`} stroke="#dbe6ff" strokeWidth="4" />
      <path
        d="M126 300c-8-104 34-178 98-210M130 352v-14"
        fill="none"
        stroke="#fff"
        strokeWidth="15"
        strokeLinecap="round"
        opacity=".6"
      />
      <path d="M92 484h376l-24 68a18 18 0 0 1-17 12H133a18 18 0 0 1-17-12z" fill="#313d68" />
      <path d="M386 484h82l-24 68a18 18 0 0 1-17 12h-55z" fill="#1c2549" />
      <rect x="66" y="456" width="428" height="42" rx="21" fill={`url(#${id}-metal)`} />
      <g fill="#39456f">
        {lights
          ? lights.map((lit, i) => (
              <circle
                key={i}
                cx={280 + (i - (lights.length - 1) / 2) * 76}
                cy="477"
                r="13"
                className="rb-light"
                fill={lit ? "#1fa866" : "#39456f"}
                style={{ transitionDelay: `${delay}ms` }}
              />
            ))
          : [100, 190, 370, 460].map((x) => <circle key={x} cx={x} cy="477" r="5" />)}
      </g>
      <text x="280" y="534" textAnchor="middle" className="rb-name">
        {name}
      </text>
    </>
  );
}
