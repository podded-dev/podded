/**
 * The mark shared with the website (website/app/logo.tsx): a sealed pod wall around the agent,
 * with one port on the wall — the egress proxy, the only way out.
 */
export function Logo({ size = 24 }: { size?: number }) {
  return (
    <span className="inline-flex items-center gap-2 text-base font-semibold tracking-tight">
      <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
        <defs>
          <linearGradient id="dash-logo-gradient" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#2878f0" />
            <stop offset="1" stopColor="#6554e8" />
          </linearGradient>
        </defs>
        <rect width="32" height="32" rx="8" fill="url(#dash-logo-gradient)" />
        <rect
          x="8"
          y="8.5"
          width="15"
          height="15"
          rx="4.5"
          fill="none"
          stroke="white"
          strokeWidth="2.6"
        />
        <circle cx="15.5" cy="16" r="2.6" fill="white" />
        <circle cx="23" cy="16" r="3.4" fill="white" />
        <circle cx="23" cy="16" r="1.4" fill="#4766ec" />
      </svg>
      Podded
    </span>
  );
}
