import { site } from "@/lib/site";

/** The mark: the robot sealed in its dome, on the airlock's amber. Same shape as app/icon.svg. */
export function Mark({ size = 32 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 34 34" aria-hidden="true">
      <path d="M5 24v-8a12 12 0 0 1 24 0v8z" fill="#24386f" stroke="#cfdcff" strokeWidth="2" />
      <rect x="10" y="14" width="14" height="9" rx="4" fill="#f3f5fc" />
      <circle cx="14.4" cy="18.5" r="1.7" fill="#0b1020" />
      <circle cx="19.6" cy="18.5" r="1.7" fill="#0b1020" />
      <rect x="3" y="24" width="28" height="6" rx="3" fill="#ffc24b" />
    </svg>
  );
}

export function Logo() {
  return (
    <span className="inline-flex items-center gap-2.5 text-lg font-semibold tracking-tight">
      <Mark />
      {site.name}
    </span>
  );
}
