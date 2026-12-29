"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

import type { NavInstallation } from "@/lib/installations/nav-installation";
import { cn } from "@/lib/utils";

import { CountBadge } from "./count-badge";
import { InstallationSwitcher } from "./installation-switcher";
import { ORGANIZATION_NAV_ITEMS, resolveNav, type NavItem } from "./nav";

function NavGroup({
  label,
  items,
  current,
  onNavigate,
}: {
  label: string;
  items: readonly NavItem[];
  current: string | null;
  onNavigate?: () => void;
}) {
  return (
    <nav aria-label={label}>
      <ul className="flex flex-col gap-1">
        {items.map((item) => {
          const active = item.href === current;
          const Icon = item.icon;
          return (
            <li key={item.href}>
              <Link
                href={item.href}
                onClick={onNavigate}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium transition-colors outline-none",
                  "focus-visible:ring-ring/50 focus-visible:ring-3",
                  active
                    ? "bg-sidebar-accent text-sidebar-accent-foreground"
                    : "text-sidebar-foreground/80 hover:bg-sidebar-accent/60 hover:text-sidebar-accent-foreground",
                )}
              >
                <Icon aria-hidden="true" className="size-4" />
                {item.label}
                {item.waiting ? (
                  <>
                    {" "}
                    <span className="ml-auto inline-flex">
                      <CountBadge count={item.waiting.count} label={item.waiting.label} />
                    </span>
                  </>
                ) : null}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

/**
 * The menu: the current installation's pages first, named after the machine, then the
 * organization's own pages below a separator. Which installation that is comes from the pathname,
 * so a deep link opens with the menu already right and nothing waits for the page's own data. An
 * id that is not one of the organization's installations leaves the first group out, as does the
 * list, the new-installation page and an organization with no machine yet.
 */
export function SidebarNav({
  installations,
  onNavigate,
}: {
  installations: readonly NavInstallation[];
  onNavigate?: () => void;
}) {
  // The same state the header's breadcrumb renders from: one answer about where the admin is,
  // across both groups, so the deepest page is the only one announced as current.
  const pathname = usePathname();
  const { installation, installationItems, currentItem } = resolveNav(pathname, installations);
  const current = currentItem?.href ?? null;

  return (
    <div className="flex flex-col gap-4">
      {installation ? (
        <>
          <div className="flex flex-col gap-1">
            <InstallationSwitcher
              pathname={pathname}
              current={installation}
              installations={installations}
              onNavigate={onNavigate}
            />
            <NavGroup
              label={installation.name}
              items={installationItems}
              current={current}
              onNavigate={onNavigate}
            />
          </div>
          <hr className="border-sidebar-border" />
        </>
      ) : null}
      <NavGroup
        label="Organization"
        items={ORGANIZATION_NAV_ITEMS}
        current={current}
        onNavigate={onNavigate}
      />
    </div>
  );
}
