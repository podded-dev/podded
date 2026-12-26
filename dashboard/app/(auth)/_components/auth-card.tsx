export function AuthCard({
  title,
  description,
  children,
  footer,
}: {
  title: string;
  description?: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
}) {
  return (
    <section className="bg-card text-card-foreground rounded-xl border p-6 shadow-sm">
      <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
      {description ? <p className="text-muted-foreground mt-1 text-sm">{description}</p> : null}
      <div className="mt-6">{children}</div>
      {footer ? <div className="text-muted-foreground mt-6 text-sm">{footer}</div> : null}
    </section>
  );
}

/** Link style shared by the auth pages: underlined, with a visible keyboard focus ring. */
export const authLinkClass =
  "rounded-sm font-medium text-foreground underline underline-offset-4 outline-none focus-visible:ring-3 focus-visible:ring-ring/50";
