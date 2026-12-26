// Space leaking out of the porthole: a faint navy halo behind the station, a few stars that
// escaped the glass, and one slow orbit with a satellite riding it. Decorative only, and desktop
// only: on phones the station stacks under the text and the halo would sit behind copy. The halo
// fades to nothing well before the text column, so contrast under the words never changes.

// Fixed, like the station's own sky, so the server and every visitor draw the same stars.
// A few are brand blue; the rest navy. [x, y, r]
// Few and sized to be seen: a handful reads as stars, a scatter of specks reads as dust.
const STARS: [number, number, number][] = [
  [138, 96, 1.8],
  [330, 38, 2.2],
  [528, 150, 2.2],
  [540, 392, 2],
  [350, 548, 1.8],
  [120, 452, 2],
];
const BLUE = new Set([1, 3, 5]);

export function HeroSpace() {
  return (
    <div
      aria-hidden="true"
      className="hero-in hero-d5 pointer-events-none absolute top-1/2 right-[-6%] hidden aspect-square w-[min(880px,66%)] -translate-y-1/2 lg:block"
    >
      <svg viewBox="0 0 600 600" className="size-full">
        <defs>
          <radialGradient id="hero-space-halo">
            <stop offset="0" stopColor="#0b1020" stopOpacity="0.09" />
            <stop offset="0.5" stopColor="#0b1020" stopOpacity="0.045" />
            <stop offset="0.78" stopColor="#0b1020" stopOpacity="0" />
          </radialGradient>
          <path id="hero-space-orbit" d="M50 310a250 210 0 1 0 500 0a250 210 0 1 0-500 0" />
        </defs>

        <rect width="600" height="600" fill="url(#hero-space-halo)" />

        <g opacity="0.45">
          {STARS.map(([x, y, r], i) => (
            <circle
              key={i}
              cx={x}
              cy={y}
              r={r}
              fill={BLUE.has(i) ? "#2878f0" : "#0b1020"}
              className={i % 2 === 0 ? "st-twinkle" : undefined}
              style={{ animationDelay: `${(i % 7) * 0.55}s` }}
            />
          ))}
        </g>

        {/* The orbit the porthole only hinted at, with a satellite riding it the slow way. */}
        <g transform="rotate(-14 300 310)">
          <use
            href="#hero-space-orbit"
            fill="none"
            stroke="#0b1020"
            strokeOpacity="0.1"
            strokeWidth="1"
            strokeDasharray="2 8"
          />
          <g className="st-motion">
            <g>
              <circle r="6" fill="#2878f0" opacity="0.15" />
              <circle r="2.2" fill="#2878f0" opacity="0.55" />
              <animateMotion dur="55s" repeatCount="indefinite">
                <mpath href="#hero-space-orbit" />
              </animateMotion>
            </g>
          </g>
        </g>
      </svg>
    </div>
  );
}
