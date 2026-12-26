"use client";

import { Dialog } from "@base-ui/react/dialog";
import { Menu, X } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import type { NavInstallation } from "@/lib/installations/nav-installation";

import { SidebarNav } from "./sidebar-nav";

/** The sidebar for phone widths: a button that opens it as a drawer (focus is trapped, Escape closes). */
export function MobileNav({
  organizationName,
  installations,
}: {
  organizationName: string;
  installations: readonly NavInstallation[];
}) {
  const [open, setOpen] = useState(false);

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger
        render={<Button variant="ghost" size="icon" className="md:hidden" />}
        aria-label="Open navigation"
      >
        <Menu aria-hidden="true" />
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-40 bg-black/40 transition-opacity data-ending-style:opacity-0 data-starting-style:opacity-0 md:hidden" />
        <Dialog.Popup className="bg-sidebar text-sidebar-foreground border-sidebar-border fixed inset-y-0 left-0 z-50 flex w-64 max-w-[85vw] flex-col gap-4 border-r p-4 transition-transform outline-none data-ending-style:-translate-x-full data-starting-style:-translate-x-full md:hidden">
          <div className="flex items-center justify-between gap-2">
            <Dialog.Title className="truncate text-sm font-semibold">
              {organizationName}
            </Dialog.Title>
            <Dialog.Close
              render={<Button variant="ghost" size="icon-sm" />}
              aria-label="Close navigation"
            >
              <X aria-hidden="true" />
            </Dialog.Close>
          </div>
          <SidebarNav installations={installations} onNavigate={() => setOpen(false)} />
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
