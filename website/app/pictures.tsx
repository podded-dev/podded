// ——— Things, not characters ———
// The objects the page talks about, drawn in the agent's materials: a server, a laptop, a closed pod.
// The agent itself is kept for where it is doing something (app/agent.tsx).

/** A server with three drawers, 0 to 200 across and 0 to 216 down. */
export function Server() {
  return (
    <>
      <rect x="24" y="6" width="152" height="204" rx="12" fill="#c4bfb3" />
      <path d="M150 6h14a12 12 0 0 1 12 12v180a12 12 0 0 1-12 12h-14z" fill="#8b867a" />
      {[22, 84, 146].map((y) => (
        <g key={y}>
          <rect x="40" y={y} width="120" height="48" rx="6" fill="#1b1b19" />
          <path
            d={`M56 ${y + 18}h52M56 ${y + 31}h34`}
            stroke="#5b5850"
            strokeWidth="4"
            strokeLinecap="round"
          />
          <path d={`M142 ${y + 16}v16`} stroke="#ffc24b" strokeWidth="6" strokeLinecap="round" />
        </g>
      ))}
    </>
  );
}

/** An open laptop, 0 to 200 across and 0 to 126 down. `lamp` is what its screen shows. */
export function Laptop({ lamp }: { lamp?: string }) {
  return (
    <>
      <rect x="28" y="0" width="144" height="100" rx="8" fill="#35342f" />
      <rect x="37" y="9" width="126" height="82" rx="3" fill="#1b1b19" />
      <path
        d="M52 32h46M52 50h72M52 68h34"
        stroke="#5b5850"
        strokeWidth="5"
        strokeLinecap="round"
      />
      {lamp ? <circle cx="146" cy="30" r="8" fill={lamp} /> : null}
      <path d="M6 102h188l6 12a7 7 0 0 1-6 10H6a7 7 0 0 1-6-10z" fill="#a39e92" />
    </>
  );
}

/** A pod with its shell closed, in the dome's coordinates (app/agent.tsx). */
export function ClosedPod({ id }: { id: string }) {
  return (
    <>
      <defs>
        <linearGradient id={`${id}-shell`} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#d9d5cb" />
          <stop offset=".45" stopColor="#a8a396" />
          <stop offset="1" stopColor="#716d62" />
        </linearGradient>
      </defs>
      <path d="M92 470V262a188 214 0 0 1 376 0v208z" fill={`url(#${id}-shell)`} />
      <path d="M280 48v422" stroke="#5b5850" strokeWidth="4" />
      <rect x="216" y="236" width="128" height="44" rx="22" fill="#1b1b19" />
      <rect x="244" y="254" width="72" height="8" rx="4" className="ag-light" />
      <rect x="66" y="462" width="428" height="102" rx="12" fill="#2a2925" />
      <rect x="66" y="462" width="428" height="6" rx="3" className="ag-light" />
    </>
  );
}
