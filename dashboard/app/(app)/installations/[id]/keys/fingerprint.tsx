/**
 * A fingerprint with its groups set apart, so eyes can compare them one by one against what the
 * machine prints. Every other group sits on a tint purely as a position aid: the groups all matter
 * the same. The first <code> carries the one full value for screen readers (and tests); the
 * grouped twin is visual only.
 */
export function Fingerprint({ value }: { value: string }) {
  return (
    <span className="block">
      <code className="sr-only">{value}</code>
      <code aria-hidden="true" className="flex flex-wrap gap-x-1 gap-y-1 font-mono text-base">
        {value.split(" ").map((group, i) => (
          <span key={i} className={i % 2 === 0 ? "bg-muted rounded px-1" : "px-0.5"}>
            {group}
          </span>
        ))}
      </code>
    </span>
  );
}
