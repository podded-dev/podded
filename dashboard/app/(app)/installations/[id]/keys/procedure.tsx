/** Steps to run somewhere else (the machine, the host), set apart from the page's own state. */
export function Procedure({ kicker, children }: { kicker: string; children: React.ReactNode }) {
  return (
    <div className="bg-muted/60 space-y-3 rounded-xl p-4">
      <p className="text-muted-foreground font-mono text-xs font-medium tracking-wider uppercase">
        {kicker}
      </p>
      {children}
    </div>
  );
}
