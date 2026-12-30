// ——— The airlock ———
// The egress proxy, drawn: a round door in an amber ring, on a stand. One drawing for the first
// screen, where it opens and shuts, and the lockdown, where it stays shut. Its door and light follow
// the `airlock` class and data attributes of whatever holds it (globals.css, "The agent").

const X = 706;
const Y = 372;

/** In the first screen's coordinates: 584 to 828 across, 250 to 564 down. */
export function Airlock({ id }: { id: string }) {
  return (
    <>
      <defs>
        <linearGradient id={`${id}-frame`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#5f5c54" />
          <stop offset=".5" stopColor="#35342f" />
          <stop offset="1" stopColor="#232320" />
        </linearGradient>
        <linearGradient id={`${id}-door`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#c4bfb3" />
          <stop offset="1" stopColor="#8b867a" />
        </linearGradient>
        <clipPath id={`${id}-hole`}>
          <circle cx={X} cy={Y} r="82" />
        </clipPath>
      </defs>
      <rect x="600" y="482" width="212" height="82" rx="12" fill="#2a2925" />
      <circle cx={X} cy={Y} r="120" fill={`url(#${id}-frame)`} />
      <circle cx={X} cy={Y} r="82" fill="#0a0a09" />
      <g clipPath={`url(#${id}-hole)`}>
        <g className="al-leaf al-leaf-top">
          <path d="M620 286h172v85H620z" fill={`url(#${id}-door)`} />
        </g>
        <g className="al-leaf al-leaf-bottom">
          <path d="M620 373h172v85H620z" fill={`url(#${id}-door)`} />
        </g>
      </g>
      <circle cx={X} cy={Y} r="101" fill="none" stroke="#ffc24b" strokeWidth="7" />
      <path
        d="M676 262a120 120 0 0 1 60 0"
        fill="none"
        stroke="currentColor"
        strokeWidth="8"
        strokeLinecap="round"
      />
    </>
  );
}
