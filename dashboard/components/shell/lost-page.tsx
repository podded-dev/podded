import { Agent } from "./agent";

/** What a page shows when it has nothing to show: not found, or failed. */
export function LostPage({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: React.ReactNode;
}) {
  return (
    <section className="flex flex-1 flex-col items-center justify-center px-4 py-20 text-center">
      <Agent mood="refused" />
      <h1 className="mt-6 text-xl font-semibold tracking-tight">{title}</h1>
      <p className="text-muted-foreground mt-2 max-w-sm text-sm">{description}</p>
      <div className="mt-6 flex flex-wrap items-center justify-center gap-2">{children}</div>
    </section>
  );
}
