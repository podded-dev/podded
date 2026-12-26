import type { ReactNode } from "react";

/**
 * The site's one code block: a dark terminal window with its title in the bar. The install
 * command, the gateway's policy and the developer's terminal in "How it works" are all this.
 */
export function CodeWindow({
  title,
  className,
  children,
}: {
  title: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      className={`overflow-hidden rounded-xl bg-[#0d1226] font-mono text-[#d7def5] ${className ?? ""}`}
    >
      <div className="flex items-center gap-1.5 border-b border-white/10 px-4 py-2.5 text-xs">
        {[0, 1, 2].map((i) => (
          <span key={i} aria-hidden="true" className="size-2 rounded-full bg-[#3a4260]" />
        ))}
        <span className="ml-2 text-[#9aa3c2]">{title}</span>
      </div>
      {children}
    </div>
  );
}
