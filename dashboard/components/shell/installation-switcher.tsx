"use client";

import { Menu } from "@base-ui/react/menu";
import { Check, ChevronDown } from "lucide-react";
import Link from "next/link";

import type { NavInstallation } from "@/lib/installations/nav-installation";

import { MENU_ITEM, MENU_POPUP } from "./menu-style";
import { installationSwitchHref } from "./nav";

/** The installation's name reads the same whether it opens a menu or only names the machine. */
const NAME_CLASS = "rounded-lg px-3 py-2 text-sm font-semibold";

/**
 * Names the installation whose pages the menu below shows, so an admin never acts on the wrong
 * machine, and switches to another of the organization's. The entries are real links: they can be
 * middle-clicked, opened in a new tab, and say where they go before one is picked. An archived
 * installation is not offered, though it is still named here while its own pages are open.
 */
export function InstallationSwitcher({
  pathname,
  current,
  installations,
  onNavigate,
}: {
  pathname: string;
  current: NavInstallation;
  installations: readonly NavInstallation[];
  onNavigate?: () => void;
}) {
  const offered = installations.filter((installation) => !installation.archived);
  // A menu that only offers where the admin already is would misstate what the interface can do.
  if (offered.every((installation) => installation.id === current.id))
    return <p className={`${NAME_CLASS} truncate`}>{current.name}</p>;

  return (
    <Menu.Root>
      <Menu.Trigger
        aria-label={`Switch installation, currently ${current.name}`}
        className={`${NAME_CLASS} hover:bg-sidebar-accent/60 focus-visible:ring-ring/50 data-popup-open:bg-sidebar-accent/60 flex w-full items-center gap-2 outline-none focus-visible:ring-3`}
      >
        <span className="min-w-0 flex-1 truncate text-left">{current.name}</span>
        <ChevronDown aria-hidden="true" className="size-4 shrink-0" />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner sideOffset={8} align="start" className="z-50 outline-none">
          <Menu.Popup className={MENU_POPUP}>
            {offered.map((installation) => {
              const open = installation.id === current.id;
              return (
                <Menu.LinkItem
                  key={installation.id}
                  render={<Link href={installationSwitchHref(pathname, installation)} />}
                  closeOnClick
                  onClick={onNavigate}
                  // "true", not "page": from a page below the menu this entry goes to the
                  // overview, so what it marks is the installation, not the page.
                  aria-current={open ? "true" : undefined}
                  className={MENU_ITEM}
                >
                  <span className="min-w-0 flex-1 truncate">{installation.name}</span>
                  {open ? <Check aria-hidden="true" className="size-4 shrink-0" /> : null}
                </Menu.LinkItem>
              );
            })}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
