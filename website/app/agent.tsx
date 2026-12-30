// ——— The agent in its pod ———
// An AI coding agent, drawn as a piece of equipment sealed under glass: graphite, a narrow visor, and
// light as its only expression. It is on the page only where the agent itself is doing something: the
// first screen, the developer connecting, and the attack on the lockdown. Elsewhere the page shows the
// thing it talks about (app/pictures.tsx). Decorative wherever it is used: the words beside it carry
// the content. Its motion is in globals.css ("The agent").

/** `steady` at work or waiting, `refused` when something stopped it, `asleep` with nobody connected. */
export type Mood = "steady" | "refused" | "asleep";

const DOME = "M92 470V262a188 214 0 0 1 376 0v208z";

/** The shades of the agent and its dome. `id` keeps two drawings on a page apart. */
export function AgentDefs({ id }: { id: string }) {
  return (
    <defs>
      <radialGradient id={`${id}-inside`} cx=".5" cy=".55" r=".7">
        <stop offset="0" stopColor="#3a3934" />
        <stop offset="1" stopColor="#1a1a18" />
      </radialGradient>
      <linearGradient id={`${id}-glass`} x1="0" y1="0" x2="1" y2=".8">
        <stop offset="0" stopColor="#fff" stopOpacity=".2" />
        <stop offset=".3" stopColor="#fff" stopOpacity=".03" />
        <stop offset="1" stopColor="#fff" stopOpacity=".07" />
      </linearGradient>
      <linearGradient id={`${id}-shell`} x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stopColor="#f1eee6" />
        <stop offset=".55" stopColor="#c4bfb3" />
        <stop offset="1" stopColor="#8b867a" />
      </linearGradient>
      <linearGradient id={`${id}-base`} x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor="#55534c" />
        <stop offset=".12" stopColor="#35342f" />
        <stop offset="1" stopColor="#232320" />
      </linearGradient>
      <clipPath id={`${id}-dome`}>
        <path d={DOME} />
      </clipPath>
    </defs>
  );
}

/** Head, visor, shoulders, and the meter on its chest that moves while it works. */
function Agent({ id, mood }: { id: string; mood: Mood }) {
  return (
    <>
      <path
        d="M142 480v-74a72 72 0 0 1 72-72h132a72 72 0 0 1 72 72v74z"
        fill={`url(#${id}-shell)`}
      />
      <path d="M362 335.8a72 72 0 0 1 56 70.2v74h-56z" fill="#6f6b60" opacity=".5" />
      <path d="M214 480v-52M346 480v-52" stroke="#6f6b60" strokeWidth="2.5" opacity=".7" />
      <g transform="translate(0 24)">
        <path d="M250 270h60v36a30 14 0 0 1-60 0z" fill="#2a2925" />
        <path d="M250 286h60M250 298h60" stroke="#4a4842" strokeWidth="2.5" />
        <rect x="196" y="134" width="168" height="142" rx="46" fill={`url(#${id}-shell)`} />
        <path
          d="M318 134a46 46 0 0 1 46 46v50a46 46 0 0 1-46 46h-14c26-34 32-98 14-142z"
          fill="#6f6b60"
          opacity=".45"
        />
        <rect x="212" y="178" width="136" height="46" rx="23" fill="#0f0f0e" />
        <g className="ag-look">
          {mood === "refused" ? (
            <rect x="262" y="197" width="36" height="8" rx="4" className="ag-light" />
          ) : (
            <rect
              x="240"
              y={mood === "asleep" ? 199 : 197}
              width="80"
              height={mood === "asleep" ? 4 : 8}
              rx="4"
              fill="#f7f5f0"
              className="ag-line"
              opacity={mood === "asleep" ? 0.28 : 1}
            />
          )}
        </g>
      </g>
      <rect x="232" y="370" width="96" height="58" rx="8" fill="#0f0f0e" />
      <g stroke="#ffc24b" strokeWidth="6" strokeLinecap="round">
        {[26, 14, 32, 20, 28].map((height, i) => (
          <path
            key={i}
            d={`M${250 + i * 15} ${399 - height / 2}v${height}`}
            className="ag-bar"
            style={{ animationDelay: `${i * -0.23}s` }}
            opacity={mood === "asleep" ? 0.25 : 1}
          />
        ))}
      </g>
    </>
  );
}

/** A pod: the agent sealed under glass, on a base with the pod's name and its status light. */
export function Dome({ id, name, mood = "steady" }: { id: string; name: string; mood?: Mood }) {
  return (
    <>
      <path d={DOME} fill={`url(#${id}-inside)`} />
      <g clipPath={`url(#${id}-dome)`}>
        <Agent id={id} mood={mood} />
      </g>
      <path d={DOME} fill={`url(#${id}-glass)`} stroke="#d9d5cb" strokeWidth="2.5" />
      <path
        d="M112 300v-38c0-96 58-172 132-190"
        fill="none"
        stroke="#fff"
        strokeWidth="3"
        strokeLinecap="round"
        opacity=".4"
      />
      <rect x="66" y="462" width="428" height="102" rx="12" fill={`url(#${id}-base)`} />
      <rect x="66" y="462" width="428" height="6" rx="3" className="ag-light" />
      <text x="280" y="527" textAnchor="middle" className="ag-name">
        {name}
      </text>
    </>
  );
}
