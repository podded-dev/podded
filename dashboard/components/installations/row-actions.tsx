"use client";

import { Menu } from "@base-ui/react/menu";
import { Ellipsis } from "lucide-react";

import { Button } from "@/components/ui/button";

const itemClassName =
  "flex w-full cursor-default items-center rounded-md px-2 py-1.5 text-sm outline-none select-none data-highlighted:bg-accent data-highlighted:text-accent-foreground";

/**
 * The "⋯" menu at the end of an installation's row: straight to its overview, its settings or its
 * history without opening the overview first. Revoking is deliberately not here: it cannot be
 * undone, so it stays on the overview page behind its confirmation. An archived installation has no
 * settings to edit.
 */
export function RowActions({
  installationId,
  name,
  archived,
}: {
  installationId: string;
  name: string;
  archived: boolean;
}) {
  const base = `/installations/${installationId}`;
  return (
    <Menu.Root>
      <Menu.Trigger
        aria-label={`Actions for ${name}`}
        render={<Button variant="ghost" size="icon-sm" />}
      >
        <Ellipsis aria-hidden="true" />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner sideOffset={4} align="end" className="z-50 outline-none">
          <Menu.Popup className="bg-popover text-popover-foreground min-w-44 rounded-lg border p-1 shadow-md outline-none">
            <Menu.LinkItem href={base} className={itemClassName}>
              Overview
            </Menu.LinkItem>
            {archived ? null : (
              <Menu.LinkItem href={`${base}/settings`} className={itemClassName}>
                Edit settings
              </Menu.LinkItem>
            )}
            <Menu.LinkItem href={`${base}/history`} className={itemClassName}>
              Settings history
            </Menu.LinkItem>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
