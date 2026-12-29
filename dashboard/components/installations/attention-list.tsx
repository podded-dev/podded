import { ArrowUpCircle, TriangleAlert } from "lucide-react";
import Link from "next/link";

import type { AttentionItem } from "@/lib/installations/attention";
import { cn } from "@/lib/utils";

/**
 * What waits for someone on an installation, at the top of its Overview: one line per problem, linking
 * to where it is fixed. Nothing at all when nothing does. An update is no problem, so it is quieter.
 */
export function AttentionList({ items }: { items: readonly AttentionItem[] }) {
  if (items.length === 0) return null;
  return (
    <section
      aria-labelledby="attention-heading"
      className="mb-8 max-w-5xl rounded-xl border border-amber-500/30 bg-amber-500/5"
    >
      <h2 id="attention-heading" className="px-4 pt-3 pb-1 text-sm font-semibold">
        Needs your attention
      </h2>
      <ul className="pb-2 text-sm">
        {items.map((item) => {
          const quiet = item.kind === "update";
          const Icon = quiet ? ArrowUpCircle : TriangleAlert;
          return (
            <li
              key={`${item.href} ${item.text}`}
              data-quiet={quiet || undefined}
              className={cn(quiet && "text-muted-foreground")}
            >
              <Link
                href={item.href}
                className="focus-visible:ring-ring/50 flex items-start gap-2.5 rounded-lg px-4 py-1.5 underline-offset-4 outline-none hover:underline focus-visible:ring-3"
              >
                <Icon
                  aria-hidden="true"
                  className={cn(
                    "mt-0.5 size-4 shrink-0",
                    !quiet && "text-amber-600 dark:text-amber-400",
                  )}
                />
                <span className="min-w-0 break-words">{item.text}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
