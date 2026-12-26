import { cn } from "@/lib/utils";

import { Logo } from "./logo";

/** One grey bar standing in for a line or a block that is still loading. Decorative on its own. */
function Bar({ className }: { className?: string }) {
  return (
    <div
      aria-hidden="true"
      className={cn("bg-muted rounded-md motion-safe:animate-pulse", className)}
    />
  );
}

/**
 * What a page shows under its header while its data loads: the outline of a table, the shape most
 * pages end up with. Announced once as "Loading…"; the bars themselves are hidden from screen readers.
 */
export function ContentSkeleton() {
  return (
    <div role="status" className="max-w-4xl">
      <span className="sr-only">Loading…</span>
      <div aria-hidden="true" className="overflow-hidden rounded-xl border">
        <div className="border-b px-4 py-3">
          <Bar className="h-3 w-40" />
        </div>
        {["w-2/3", "w-1/2", "w-3/5"].map((width) => (
          <div key={width} className="border-b px-4 py-4 last:border-b-0">
            <Bar className={cn("h-4", width)} />
          </div>
        ))}
      </div>
    </div>
  );
}

/** A card while it loads, for the pages outside the dashboard's frame (onboarding). */
export function CardSkeleton() {
  return (
    <div role="status" className="bg-card rounded-xl border p-6 shadow-sm">
      <span className="sr-only">Loading…</span>
      <div aria-hidden="true" className="space-y-3">
        <Bar className="h-6 w-56 max-w-full" />
        <Bar className="h-4 w-72 max-w-full" />
        <Bar className="mt-6 h-10 w-full" />
        <Bar className="h-10 w-32" />
      </div>
    </div>
  );
}

/** A whole page while it loads, for the pages whose header waits for the same data as the rest. */
export function PageSkeleton() {
  return (
    <>
      <div aria-hidden="true" className="mb-6 space-y-2">
        <Bar className="h-7 w-48" />
        <Bar className="h-4 w-80 max-w-full" />
      </div>
      <ContentSkeleton />
    </>
  );
}

/**
 * The dashboard's frame while the session and the organization load: the sidebar and the header in
 * their places, empty, around a page skeleton. The same grid as AppShell, so nothing moves when the
 * real one arrives.
 */
export function ShellSkeleton() {
  return (
    <div className="min-h-screen md:grid md:grid-cols-[15rem_minmax(0,1fr)]">
      <aside
        aria-hidden="true"
        className="bg-sidebar text-sidebar-foreground border-sidebar-border hidden border-r p-4 md:block"
      >
        <div className="px-3">
          <Logo />
          <Bar className="mt-2 mb-6 h-3 w-24" />
        </div>
        <div className="space-y-3 px-3">
          {["w-28", "w-20", "w-24", "w-32", "w-24"].map((width, index) => (
            <Bar key={index} className={cn("h-4", width)} />
          ))}
        </div>
      </aside>
      <div className="flex min-w-0 flex-col">
        <div aria-hidden="true" className="bg-background flex h-14 items-center border-b px-4">
          <Bar className="h-4 w-44" />
        </div>
        <main className="flex-1 p-4 md:p-6">
          <PageSkeleton />
        </main>
      </div>
    </div>
  );
}
