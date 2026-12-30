/** One line of an account card: what it is, its value, and what can be done about it. */
export function Row({
  label,
  hint,
  action,
  children,
}: {
  label: string;
  hint?: string;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3">
      <div className="grid min-w-0 flex-1 basis-60 gap-x-4 gap-y-1 text-sm sm:grid-cols-[8rem_minmax(0,1fr)]">
        <p className="text-muted-foreground">{label}</p>
        <div className="min-w-0">
          <p className="font-medium wrap-anywhere">{children}</p>
          {hint ? <p className="text-muted-foreground">{hint}</p> : null}
        </div>
      </div>
      {action}
    </div>
  );
}
