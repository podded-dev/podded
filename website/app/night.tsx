// The night behind the first screen and the closing panel: a deep sky, a few stars, and the edge of a
// planet below. Decorative.

// Drawn from a fixed seed, so the server and every visitor get the same stars. They keep to the right:
// the first screen's text is on the left.
const STARS = (() => {
  let seed = 7;
  const next = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  return Array.from({ length: 34 }, () => ({
    x: Math.round(640 + next() * 790),
    y: Math.round(next() * 640),
    r: (0.4 + next() * 1.3).toFixed(1),
    opacity: (0.2 + next() * 0.6).toFixed(2),
  }));
})();

/** `stars` is off where text runs across the whole width. */
export function Night({ stars = true }: { stars?: boolean }) {
  return (
    <svg
      viewBox="0 0 1440 900"
      preserveAspectRatio="xMidYMax slice"
      aria-hidden="true"
      className="absolute inset-0 -z-10 size-full"
    >
      <defs>
        <linearGradient id="night-sky" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#111110" />
          <stop offset=".7" stopColor="#121212" />
          <stop offset="1" stopColor="#161614" />
        </linearGradient>
        <linearGradient id="night-dawn" x1="0" y1="0" x2="1" y2="0">
          <stop offset=".18" stopColor="#ffc24b" stopOpacity="0" />
          <stop offset=".5" stopColor="#ffc24b" />
          <stop offset=".82" stopColor="#ffc24b" stopOpacity="0" />
        </linearGradient>
        <linearGradient id="night-planet" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#1d1c19" />
          <stop offset=".25" stopColor="#161614" />
          <stop offset="1" stopColor="#111110" />
        </linearGradient>
      </defs>
      <path fill="url(#night-sky)" d="M0 0h1440v900H0z" />
      {stars ? (
        <g fill="#f7f5f0" className="max-lg:hidden">
          {STARS.map((star, i) => (
            <circle key={i} cx={star.x} cy={star.y} r={star.r} opacity={star.opacity} />
          ))}
        </g>
      ) : null}
      <ellipse cx="960" cy="1605" rx="1500" ry="850" fill="#ffc24b" opacity=".035" />
      <ellipse
        cx="960"
        cy="1615"
        rx="1490"
        ry="840"
        fill="url(#night-planet)"
        stroke="url(#night-dawn)"
        strokeOpacity=".9"
        strokeWidth="2"
      />
    </svg>
  );
}
