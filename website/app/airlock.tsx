// ——— The airlock ———
// The egress proxy, drawn: a round amber door on a stand, with a lamp above it. One drawing for the
// first screen, where it opens and shuts, and the lockdown, where it stays shut. Its door and lamp
// follow the `airlock` class and data attributes of whatever holds it (globals.css, "The robot").

const X = 706;
const Y = 372;

const BOLTS = Array.from({ length: 12 }, (_, i) => {
  const angle = ((i + 0.5) * Math.PI) / 6;
  return { x: (X + 107 * Math.cos(angle)).toFixed(1), y: (Y + 107 * Math.sin(angle)).toFixed(1) };
});
const STRIPES = Array.from({ length: 8 }, (_, i) => `M${622 + i * 24} 372l10-16h11l-10 16z`).join(
  "",
);

/** In the first screen's coordinates: 584 to 828 across, 228 to 556 down. */
export function Airlock({ id }: { id: string }) {
  return (
    <>
      <defs>
        <linearGradient id={`${id}-amber`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#ffdd93" />
          <stop offset=".45" stopColor="#ffc24b" />
          <stop offset="1" stopColor="#b87410" />
        </linearGradient>
        <linearGradient id={`${id}-door`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#6b779f" />
          <stop offset="1" stopColor="#333e66" />
        </linearGradient>
        <clipPath id={`${id}-hole`}>
          <circle cx={X} cy={Y} r="78" />
        </clipPath>
      </defs>
      <path d="M618 470h176l22 86H596z" fill="#313d68" />
      <path d="M730 470h64l22 86h-86z" fill="#1c2549" />
      <circle cx={X} cy={Y} r="122" fill={`url(#${id}-amber)`} />
      <circle cx={X} cy={Y} r="92" fill="#7b4c08" />
      <circle cx={X} cy={Y} r="78" fill="#070c1d" />
      <g fill="#8a5a0d">
        {BOLTS.map((bolt) => (
          <circle key={`${bolt.x} ${bolt.y}`} cx={bolt.x} cy={bolt.y} r="5" />
        ))}
      </g>
      <g clipPath={`url(#${id}-hole)`}>
        <g className="al-leaf al-leaf-top">
          <path d="M620 290h172v82H620z" fill={`url(#${id}-door)`} />
          <path d="M620 356h172v16H620z" fill="#ffc24b" />
          <path d={STRIPES} fill="#1b1407" />
        </g>
        <g className="al-leaf al-leaf-bottom">
          <path d="M620 372h172v84H620z" fill={`url(#${id}-door)`} />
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
      <circle cx={X} cy="243" r="8" className="rb-lamp" />
    </>
  );
}
