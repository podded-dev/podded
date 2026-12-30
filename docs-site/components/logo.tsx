import { site } from "@/lib/site";

/**
 * The mark shared with the website (website/app/logo.tsx): the agent's face in its dome, on the
 * airlock's amber. Same shape as app/icon.svg, the browser tab's icon.
 */
export function Logo() {
  return (
    <span className="inline-flex items-center gap-2 font-semibold tracking-tight">
      <svg width={28} height={28} viewBox="0 0 34 34" aria-hidden="true">
        <path d="M5 24v-8a12 12 0 0 1 24 0v8z" fill="#232320" stroke="#a39e92" strokeWidth="1.5" />
        <rect x="10.4" y="13" width="4" height="7" rx="2" fill="#f7f5f0" />
        <rect x="19.6" y="13" width="4" height="7" rx="2" fill="#f7f5f0" />
        <rect x="3" y="24" width="28" height="6" rx="2" fill="#ffc24b" />
      </svg>
      {site.name} docs
    </span>
  );
}
