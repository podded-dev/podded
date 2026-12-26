"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Fragment } from "react";

import type { NavInstallation } from "@/lib/installations/nav-installation";
import { cn } from "@/lib/utils";

import { breadcrumbTrail } from "./nav";

/**
 * Where the admin is, said in the header: organization / installation / page. It reads the
 * pathname and the organization's installations, the same state the sidebar renders from, so a
 * bookmarked deep link says whose organization, which machine and what page from its first paint,
 * before the page's own data has arrived.
 *
 * Steps above the page are links back up; the page you are on is text, announced as current, and
 * a step that is neither says where you are without claiming to be a page. The separators are
 * their own hidden steps, so a screen reader reads the trail and not the slashes.
 */
export function Breadcrumb({
  organizationName,
  installations,
}: {
  organizationName: string;
  installations: readonly NavInstallation[];
}) {
  const trail = breadcrumbTrail(usePathname(), organizationName, installations);

  return (
    <nav aria-label="Breadcrumb" className="min-w-0 flex-1">
      <ol className="flex min-w-0 items-center gap-1.5 overflow-hidden text-sm">
        {trail.map((crumb, index) => (
          <Fragment key={index}>
            {index > 0 ? (
              <li aria-hidden="true" className="text-muted-foreground/60">
                /
              </li>
            ) : null}
            <li
              aria-current={crumb.current ? "page" : undefined}
              className={cn(
                "truncate",
                crumb.current ? "text-foreground font-medium" : "text-muted-foreground",
              )}
            >
              {crumb.href ? (
                <Link
                  href={crumb.href}
                  className="hover:text-foreground focus-visible:ring-ring/50 rounded-sm outline-none focus-visible:ring-3"
                >
                  {crumb.label}
                </Link>
              ) : (
                crumb.label
              )}
            </li>
          </Fragment>
        ))}
      </ol>
    </nav>
  );
}
