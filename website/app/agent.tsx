// ——— The agent in its pod ———
// The site's mascot: an AI coding agent whose own body has the shape of a pod, with a belt in the
// airlock's amber. Two eyes are its whole expression: no mouth, no arms, nothing that bounces. The
// logo is the same face (app/logo.tsx). It is on the page only where the agent itself is doing
// something: the first screen, the developer connecting, and the attack on the lockdown. Elsewhere the
// page shows the thing it talks about (app/pictures.tsx). Decorative wherever it is used: the words
// beside it carry the content. Its motion is in globals.css ("The agent").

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
      <linearGradient id={`${id}-shell`} x1=".1" y1="0" x2=".95" y2=".9">
        <stop offset="0" stopColor="#fdfbf6" />
        <stop offset=".5" stopColor="#e6e1d6" />
        <stop offset="1" stopColor="#a59f91" />
      </linearGradient>
      <linearGradient id={`${id}-belt`} x1="0" y1="0" x2="1" y2="0">
        <stop offset="0" stopColor="#ffd27a" />
        <stop offset=".45" stopColor="#ffc24b" />
        <stop offset="1" stopColor="#cf9020" />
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

const EYES = [234, 326];

/** Open when steady, half closed for a moment when refused, shut when nobody is connected. */
function Eye({ x, mood }: { x: number; mood: Mood }) {
  if (mood === "asleep")
    return (
      <path
        d={`M${x - 19} 316q19 15 38 0`}
        fill="none"
        stroke="#f7f5f0"
        strokeWidth="7"
        strokeLinecap="round"
        opacity=".55"
      />
    );
  return (
    <>
      <rect x={x - 14} y="292" width="28" height="46" rx="14" fill="#f7f5f0" className="ag-lid" />
      {mood === "refused" ? (
        <rect x={x - 18} y="288" width="36" height="25" fill="#12120f" className="ag-sulk" />
      ) : null}
    </>
  );
}

/** One arch for a body, a dark face set low in it, and the belt. */
function Agent({ id, mood }: { id: string; mood: Mood }) {
  return (
    <>
      <path d="M156 480V284a124 128 0 0 1 248 0v196z" fill={`url(#${id}-shell)`} />
      <path
        d="M184 344v-52a96 92 0 0 1 192 0v52a34 34 0 0 1-34 34H218a34 34 0 0 1-34-34z"
        fill="#12120f"
      />
      <path
        d="M205 262q13-32 46-43"
        fill="none"
        stroke="#fff"
        strokeWidth="7"
        strokeLinecap="round"
        opacity=".2"
      />
      <g className="ag-look">
        <g className="ag-read">
          {EYES.map((x) => (
            <Eye key={x} x={x} mood={mood} />
          ))}
        </g>
      </g>
      <rect x="147" y="408" width="266" height="25" rx="12.5" fill={`url(#${id}-belt)`} />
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
