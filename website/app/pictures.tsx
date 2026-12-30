// ——— Things, not characters ———
// The objects the page talks about, drawn in the robot's style: a server, a laptop, a pod with its
// shutters closed. The robot itself is kept for where the agent is doing something (app/robot.tsx).

/** A server with three drawers, 0 to 200 across and 0 to 216 down. */
export function Server() {
  return (
    <>
      <ellipse cx="100" cy="206" rx="86" ry="9" fill="#070b18" opacity=".6" />
      <rect x="24" y="6" width="152" height="196" rx="18" fill="#a9b5d6" />
      <path d="M146 6h12a18 18 0 0 1 18 18v160a18 18 0 0 1-18 18h-12z" fill="#66749f" />
      {[22, 82, 142].map((y) => (
        <g key={y}>
          <rect x="40" y={y} width="120" height="46" rx="10" fill="#0b1228" />
          <path
            d={`M56 ${y + 16}h50M56 ${y + 30}h34`}
            stroke="#47547f"
            strokeWidth="6"
            strokeLinecap="round"
          />
          <circle cx="140" cy={y + 23} r="7" fill="#ffc24b" />
        </g>
      ))}
    </>
  );
}

/** An open laptop, 0 to 200 across and 0 to 130 down. `lamp` is what its screen shows. */
export function Laptop({ lamp }: { lamp?: string }) {
  return (
    <>
      <rect x="28" y="0" width="144" height="100" rx="12" fill="#27355f" />
      <rect x="38" y="10" width="124" height="80" rx="5" fill="#0b1228" />
      <path
        d="M52 30h52M52 48h74M52 66h36"
        stroke="#47547f"
        strokeWidth="6"
        strokeLinecap="round"
      />
      {lamp ? <circle cx="146" cy="30" r="7" fill={lamp} /> : null}
      <path d="M8 100h184l8 14a8 8 0 0 1-7 12H7a8 8 0 0 1-7-12z" fill="#a9b5d6" />
      <path d="M80 100h40v6a4 4 0 0 1-4 4H84a4 4 0 0 1-4-4z" fill="#66749f" />
    </>
  );
}

/** A pod with its shutters closed, in the dome's coordinates (app/robot.tsx). */
export function ClosedPod({ id }: { id: string }) {
  return (
    <>
      <defs>
        <linearGradient id={`${id}-shell`} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#8fa0cf" />
          <stop offset=".3" stopColor="#5a6aa3" />
          <stop offset="1" stopColor="#232f5e" />
        </linearGradient>
        <linearGradient id={`${id}-ring`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#f2f5ff" />
          <stop offset=".4" stopColor="#a9b5d6" />
          <stop offset="1" stopColor="#4a5681" />
        </linearGradient>
      </defs>
      <path d="M92 470V262a188 214 0 0 1 376 0v208z" fill={`url(#${id}-shell)`} />
      <path
        d="M280 48v422M186 76c-30 60-34 120-34 186v208M374 76c30 60 34 120 34 186v208"
        fill="none"
        stroke="#17234f"
        strokeWidth="6"
        opacity=".6"
      />
      <circle cx="280" cy="250" r="62" fill="#17234f" />
      <circle cx="280" cy="250" r="46" fill="#0b1228" stroke="#cdd8f6" strokeWidth="8" />
      <circle cx="280" cy="250" r="17" className="rb-lamp" />
      <path d="M92 484h376l-24 68a18 18 0 0 1-17 12H133a18 18 0 0 1-17-12z" fill="#313d68" />
      <path d="M386 484h82l-24 68a18 18 0 0 1-17 12h-55z" fill="#1c2549" />
      <rect x="66" y="456" width="428" height="42" rx="21" fill={`url(#${id}-ring)`} />
      <g fill="#39456f">
        {[100, 190, 370, 460].map((x) => (
          <circle key={x} cx={x} cy="477" r="5" />
        ))}
      </g>
    </>
  );
}

/** Laptops all over the place, each with its own light: nobody sees them all. */
export function ScatteredLaptops() {
  const laptops = [
    { x: 24, y: 40, size: 0.8, turn: -9, lamp: "#ffc24b" },
    { x: 226, y: 8, size: 0.66, turn: 6, lamp: "#ff7a6e" },
    { x: 404, y: 46, size: 0.86, turn: 10, lamp: "#62d99a" },
    { x: 116, y: 178, size: 0.94, turn: 5, lamp: "#62d99a" },
    { x: 340, y: 196, size: 0.78, turn: -7, lamp: "#ffc24b" },
  ];
  return (
    <svg viewBox="0 0 600 320" aria-hidden="true" className="block h-64 w-full sm:h-80">
      {laptops.map(({ x, y, size, turn, lamp }, i) => (
        <g key={i} transform={`translate(${x} ${y}) rotate(${turn}) scale(${size})`}>
          <g className="laptop" style={{ animationDelay: `${i * -1.3}s` }}>
            <Laptop lamp={lamp} />
          </g>
        </g>
      ))}
    </svg>
  );
}

/** The same laptops, each with one line to the same server. */
export function OneServer() {
  const lines = [
    "M112 74C170 74 190 128 236 128",
    "M112 252C170 252 190 198 236 198",
    "M488 74C430 74 410 128 364 128",
    "M488 252C430 252 410 198 364 198",
  ];
  return (
    <svg viewBox="0 0 600 320" aria-hidden="true" className="block h-64 w-full sm:h-80">
      <g fill="none" strokeWidth="5" strokeLinecap="round">
        {lines.map((line, i) => (
          <g key={line}>
            <path d={line} stroke="#2c3658" />
            <path
              d={line}
              stroke="#62d99a"
              pathLength="100"
              strokeDasharray="10 90"
              className="wire"
              style={{ animationDelay: `${i * -0.7}s` }}
            />
          </g>
        ))}
      </g>
      {[
        [10, 40],
        [10, 218],
        [490, 40],
        [490, 218],
      ].map(([x, y]) => (
        <g key={`${x} ${y}`} transform={`translate(${x} ${y}) scale(0.5)`}>
          <Laptop />
        </g>
      ))}
      <g transform="translate(186 34) scale(1.14)">
        <Server />
      </g>
    </svg>
  );
}
