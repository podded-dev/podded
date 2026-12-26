"use client";

import { Menu } from "@base-ui/react/menu";
import { Check, ChevronDown } from "lucide-react";
import { useRef, useState } from "react";

import { cn } from "@/lib/utils";

import { MENU_ITEM, MENU_POPUP } from "./menu-style";
import { THEMES, applyTheme, parseTheme, readStoredTheme, type Theme } from "./theme";

const THEME_LABELS: Record<Theme, string> = { light: "Light", dark: "Dark", system: "System" };

export function UserMenu({ email }: { email: string }) {
  // The menu content is only mounted while open, so reading storage here cannot cause a
  // server/client mismatch.
  const [theme, setTheme] = useState<Theme>(() =>
    typeof window === "undefined" ? "system" : readStoredTheme(window.localStorage),
  );
  const logoutForm = useRef<HTMLFormElement>(null);

  function chooseTheme(next: Theme) {
    setTheme(next);
    applyTheme(next, {
      root: document.documentElement,
      storage: window.localStorage,
      prefersDark: window.matchMedia("(prefers-color-scheme: dark)").matches,
    });
  }

  return (
    <>
      {/* Submitted by the "Log out" item. POST only, so a link cannot log anyone out. */}
      <form ref={logoutForm} action="/logout" method="post" hidden />
      <Menu.Root>
        <Menu.Trigger
          aria-label={`Account menu for ${email}`}
          className="hover:bg-muted focus-visible:ring-ring/50 data-popup-open:bg-muted flex max-w-full items-center gap-2 rounded-lg px-2 py-1.5 text-sm outline-none focus-visible:ring-3"
        >
          <span
            aria-hidden="true"
            className="bg-primary text-primary-foreground flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-medium uppercase"
          >
            {email.charAt(0) || "?"}
          </span>
          <span className="hidden max-w-48 truncate sm:inline">{email}</span>
          <ChevronDown aria-hidden="true" className="size-4 shrink-0" />
        </Menu.Trigger>
        <Menu.Portal>
          <Menu.Positioner sideOffset={8} align="end" className="z-50 outline-none">
            <Menu.Popup className={MENU_POPUP}>
              <Menu.Group>
                <Menu.GroupLabel className="text-muted-foreground truncate px-2 py-1.5 text-xs">
                  {email}
                </Menu.GroupLabel>
              </Menu.Group>
              <Menu.Separator className="bg-border my-1 h-px" />
              <Menu.LinkItem href="/account" className={MENU_ITEM}>
                Account
              </Menu.LinkItem>
              <Menu.Separator className="bg-border my-1 h-px" />
              <Menu.Group>
                <Menu.GroupLabel className="text-muted-foreground px-2 py-1.5 text-xs">
                  Theme
                </Menu.GroupLabel>
                <Menu.RadioGroup
                  value={theme}
                  onValueChange={(value) => chooseTheme(parseTheme(value))}
                >
                  {THEMES.map((option) => (
                    <Menu.RadioItem
                      key={option}
                      value={option}
                      closeOnClick={false}
                      className={cn(MENU_ITEM, "justify-between")}
                    >
                      {THEME_LABELS[option]}
                      <Menu.RadioItemIndicator>
                        <Check aria-hidden="true" className="size-4" />
                      </Menu.RadioItemIndicator>
                    </Menu.RadioItem>
                  ))}
                </Menu.RadioGroup>
              </Menu.Group>
              <Menu.Separator className="bg-border my-1 h-px" />
              <Menu.Item className={MENU_ITEM} onClick={() => logoutForm.current?.requestSubmit()}>
                Log out
              </Menu.Item>
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>
    </>
  );
}
