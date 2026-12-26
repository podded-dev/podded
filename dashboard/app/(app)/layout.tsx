import { Suspense } from "react";

import { AppShell } from "@/components/shell/app-shell";
import { ShellSkeleton } from "@/components/shell/page-skeleton";
import { listInstallationsForNav } from "@/lib/installations/nav-list";
import { requireMembership } from "@/lib/server/membership";
import { requireUser } from "@/lib/supabase/require-user";

// Reading the session is request-time data, so it happens inside Suspense (cacheComponents).
async function AuthenticatedShell({ children }: { children: React.ReactNode }) {
  const user = await requireUser();
  // A user without an organization goes to /onboarding (which lives outside this layout).
  const membership = await requireMembership(user.id);
  // The menu's own data, loaded here so every page's sidebar is right before the page's data lands.
  const installations = await listInstallationsForNav();
  return (
    <AppShell
      organizationName={membership.organizationName}
      userEmail={user.email ?? ""}
      installations={installations}
    >
      {children}
    </AppShell>
  );
}

export default function AppLayout({ children }: { children: React.ReactNode }) {
  return (
    <Suspense fallback={<ShellSkeleton />}>
      <AuthenticatedShell>{children}</AuthenticatedShell>
    </Suspense>
  );
}
