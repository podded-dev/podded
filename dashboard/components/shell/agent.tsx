const DOME = "M92 470V262a188 214 0 0 1 376 0v208z";

/**
 * The website's agent in its pod (website/app/agent.tsx), standing still: `asleep` where there is
 * nothing to run yet, `refused` where a page could not be shown. Decorative: the words beside it
 * carry the content. Use it once on a page; a list that is only filtered to nothing keeps an icon.
 */
export function Agent({ mood }: { mood: "asleep" | "refused" }) {
  return (
    <svg viewBox="56 40 448 484" width="112" height="121" aria-hidden="true">
      <defs>
        <radialGradient id="agent-inside" cx=".5" cy=".55" r=".7">
          <stop offset="0" stopColor="#3a3934" />
          <stop offset="1" stopColor="#1a1a18" />
        </radialGradient>
        <linearGradient id="agent-shell" x1=".1" y1="0" x2=".95" y2=".9">
          <stop offset="0" stopColor="#fdfbf6" />
          <stop offset=".5" stopColor="#e6e1d6" />
          <stop offset="1" stopColor="#a59f91" />
        </linearGradient>
        <linearGradient id="agent-belt" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#ffd27a" />
          <stop offset=".45" stopColor="#ffc24b" />
          <stop offset="1" stopColor="#cf9020" />
        </linearGradient>
      </defs>
      <path d={DOME} fill="url(#agent-inside)" />
      <path d="M156 470V284a124 128 0 0 1 248 0v186z" fill="url(#agent-shell)" />
      <path
        d="M184 344v-52a96 92 0 0 1 192 0v52a34 34 0 0 1-34 34H218a34 34 0 0 1-34-34z"
        fill="#12120f"
      />
      {mood === "asleep" ? (
        <path
          d="M215 316q19 15 38 0M307 316q19 15 38 0"
          fill="none"
          stroke="#f7f5f0"
          strokeWidth="9"
          strokeLinecap="round"
          opacity=".7"
        />
      ) : (
        <path d="M217 312h34v7a17 17 0 0 1-34 0zM309 312h34v7a17 17 0 0 1-34 0z" fill="#f7f5f0" />
      )}
      <rect x="147" y="408" width="266" height="25" rx="12.5" fill="url(#agent-belt)" />
      <path d={DOME} fill="none" stroke="#a39e92" strokeWidth="5" />
      <path
        d="M116 300v-38c0-92 54-166 124-186"
        fill="none"
        stroke="#fff"
        strokeWidth="6"
        strokeLinecap="round"
        opacity=".35"
      />
      <rect x="66" y="462" width="428" height="58" rx="12" fill="#2c2b27" />
      <rect
        x="66"
        y="462"
        width="428"
        height="9"
        rx="4.5"
        fill={mood === "asleep" ? "#8b867a" : "#ff7a6e"}
      />
    </svg>
  );
}
