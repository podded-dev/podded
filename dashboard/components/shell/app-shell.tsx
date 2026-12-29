import type { NavInstallation } from "@/lib/installations/nav-installation";

import { Breadcrumb } from "./breadcrumb";
import { Logo } from "./logo";
import { MenuInstallations } from "./menu-in-step";
import { ScrollToSection } from "./scroll-to-section";
import { SidebarNav } from "./sidebar-nav";
import { MobileNav } from "./mobile-nav";
import { ThemeSync } from "./theme-sync";
import { UserMenu } from "./user-menu";

/**
 * Layout around every page behind login: sidebar (a drawer on phones), header with the breadcrumb
 * saying where the admin is and the user menu. Static: everything it shows comes in as props. The
 * installations are the organization's, for the menu and the breadcrumb alike; which one is
 * current each works out from the pathname, so no page has to pass anything.
 */
export function AppShell({
  organizationName,
  userEmail,
  installations,
  children,
}: {
  organizationName: string;
  userEmail: string;
  installations: readonly NavInstallation[];
  children: React.ReactNode;
}) {
  return (
    <div className="min-h-screen md:grid md:grid-cols-[15rem_minmax(0,1fr)]">
      <ThemeSync />
      <ScrollToSection />
      <a
        href="#main-content"
        className="bg-background focus-visible:ring-ring/50 sr-only z-50 rounded-md px-3 py-2 text-sm focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus-visible:ring-3"
      >
        Skip to content
      </a>

      <aside className="bg-sidebar text-sidebar-foreground border-sidebar-border hidden border-r p-4 md:block">
        <div className="px-3">
          <Logo />
          <p className="text-muted-foreground mt-1 mb-6 truncate text-xs font-medium">
            {organizationName}
          </p>
        </div>
        <SidebarNav installations={installations} />
      </aside>

      <div className="flex min-w-0 flex-col">
        <header className="bg-background sticky top-0 z-30 flex h-14 items-center gap-2 border-b px-4">
          <MobileNav organizationName={organizationName} installations={installations} />
          <Breadcrumb organizationName={organizationName} installations={installations} />
          <div className="ml-auto min-w-0">
            <UserMenu email={userEmail} />
          </div>
        </header>
        <main id="main-content" tabIndex={-1} className="flex-1 p-4 outline-none md:p-6">
          <MenuInstallations value={installations}>{children}</MenuInstallations>
        </main>
      </div>
    </div>
  );
}
