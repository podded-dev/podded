import type { ReactNode } from "react";

/** Shared building blocks for article bodies: headings, prose, lists, figures and tables. */

export function H2({ children }: { children: ReactNode }) {
  return <h2 className="mt-14 text-2xl font-semibold tracking-tight sm:text-3xl">{children}</h2>;
}

export function H3({ children }: { children: ReactNode }) {
  return <h3 className="mt-10 text-lg font-semibold tracking-tight">{children}</h3>;
}

export function P({ children }: { children: ReactNode }) {
  return <p className="text-muted-foreground mt-5 leading-[1.75]">{children}</p>;
}

export function UL({ children }: { children: ReactNode }) {
  return <ul className="mt-5 grid gap-2.5">{children}</ul>;
}

export function LI({ children }: { children: ReactNode }) {
  return (
    <li className="text-muted-foreground flex gap-3 leading-[1.7]">
      <span
        aria-hidden="true"
        className="bg-brand-text/40 mt-[0.65rem] size-1.5 flex-none rounded-full"
      />
      <span>{children}</span>
    </li>
  );
}

export function OL({ children }: { children: ReactNode }) {
  return <ol className="mt-5 grid gap-2.5">{children}</ol>;
}

export function NumLI({ n, children }: { n: number; children: ReactNode }) {
  return (
    <li className="text-muted-foreground flex gap-3 leading-[1.7]">
      <span
        aria-hidden="true"
        className="bg-brand-soft text-brand-text mt-0.5 flex size-5 flex-none items-center justify-center rounded-full font-mono text-[11px] font-semibold"
      >
        {n}
      </span>
      <span>{children}</span>
    </li>
  );
}

/** A diagram: navy panel, a caption, and a screen-reader summary that carries the same content. */
export function Figure({
  summary,
  caption,
  children,
}: {
  summary: string;
  caption: string;
  children: ReactNode;
}) {
  return (
    <figure className="mt-10">
      <div className="overflow-hidden rounded-2xl border border-white/10 bg-[#0b1020] p-6 sm:p-8">
        <p className="sr-only">{summary}</p>
        <div aria-hidden="true" className="select-none">
          {children}
        </div>
      </div>
      <figcaption className="text-muted-foreground mt-3 px-1 text-sm">{caption}</figcaption>
    </figure>
  );
}

/** A labelled box inside a diagram. `tone` tints the border and label. */
export function Node({
  label,
  sub,
  tone = "plain",
  className,
}: {
  label: string;
  sub?: string;
  tone?: "plain" | "brand" | "good" | "bad" | "ghost";
  className?: string;
}) {
  const tones = {
    plain: "border-white/20 bg-[#11182e] text-[#d7def5]",
    brand: "border-[#8fb3f9]/45 bg-[#11182e] text-[#8fb3f9]",
    good: "border-[#5dd39e]/45 bg-[#5dd39e]/[0.07] text-[#9fe7c4]",
    bad: "border-[#f0847c]/40 bg-[#f0847c]/[0.06] text-[#f0a49e]",
    ghost: "border-white/10 bg-transparent text-[#7c86a8]",
  } as const;

  return (
    <div
      className={`flex flex-col items-center justify-center gap-0.5 rounded-xl border px-3 py-3 text-center font-mono text-[11px] leading-tight sm:text-xs ${tones[tone]} ${className ?? ""}`}
    >
      <span>{label}</span>
      {sub ? <span className="text-[10px] text-[#7c86a8]">{sub}</span> : null}
    </div>
  );
}

/**
 * A row of nodes joined by arrows. Below `sm` the row becomes a column and the
 * arrows turn to point down, so the diagram never has to scroll sideways on a phone.
 */
export function Flow({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-col gap-2 sm:flex-row sm:items-stretch sm:gap-1">{children}</div>
  );
}

/** A connector between two nodes: points down in a stacked column, right in a row. */
export function Arrow({
  label,
  tone = "plain",
}: {
  label?: string;
  tone?: "plain" | "good" | "bad";
}) {
  const stroke = { plain: "#8fb3f9", good: "#5dd39e", bad: "#f0847c" }[tone];
  return (
    <div className="flex items-center justify-center gap-2 sm:min-w-10 sm:flex-1 sm:flex-col sm:gap-1 sm:px-1">
      {label ? (
        <span className="order-2 font-mono text-[9px] tracking-wide whitespace-nowrap text-[#7c86a8] uppercase sm:order-none">
          {label}
        </span>
      ) : null}
      <svg viewBox="0 0 8 24" className="h-6 w-2 sm:hidden" aria-hidden="true">
        <line x1="4" y1="0" x2="4" y2="17" stroke={stroke} strokeWidth="1.5" />
        <path d="M1.5 17 L4 23 L6.5 17 Z" fill={stroke} />
      </svg>
      <svg
        viewBox="0 0 40 8"
        className="hidden h-2 w-full sm:block"
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        <line x1="0" y1="4" x2="33" y2="4" stroke={stroke} strokeWidth="1.5" />
        <path d="M33 1.5 L39 4 L33 6.5 Z" fill={stroke} />
      </svg>
    </div>
  );
}

/** The diagram's section label, e.g. "your machine". */
export function DiagramLabel({ children }: { children: ReactNode }) {
  return (
    <span className="font-mono text-[10px] tracking-[0.12em] text-[#7c86a8] uppercase">
      {children}
    </span>
  );
}

export function Table({
  head,
  rows,
  note,
}: {
  head: [string, string, string];
  rows: [string, string, string][];
  note?: string;
}) {
  return (
    <div className="mt-10">
      <div className="border-border overflow-x-auto rounded-2xl border">
        <table className="w-full border-collapse text-left text-sm">
          <thead>
            <tr className="bg-muted">
              {head.map((h, i) => (
                <th
                  key={h}
                  scope="col"
                  className={`px-5 py-3.5 font-medium ${i === 0 ? "text-foreground" : "text-brand-text"}`}
                >
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row[0]} className="border-border border-t">
                <th scope="row" className="text-foreground px-5 py-3.5 text-left font-medium">
                  {row[0]}
                </th>
                <td className="text-muted-foreground px-5 py-3.5">{row[1]}</td>
                <td className="text-muted-foreground px-5 py-3.5">{row[2]}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {note ? <p className="text-muted-foreground mt-3 px-1 text-sm">{note}</p> : null}
    </div>
  );
}

/** A pull-out for the one idea a section turns on. */
export function Callout({ children }: { children: ReactNode }) {
  return (
    <p className="border-brand-text/30 bg-brand-soft text-foreground mt-8 rounded-r-xl border-l-2 py-4 pr-5 pl-5 leading-[1.7]">
      {children}
    </p>
  );
}
