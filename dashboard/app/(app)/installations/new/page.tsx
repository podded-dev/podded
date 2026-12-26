import type { Metadata } from "next";
import { Suspense } from "react";

import { PageHeader } from "@/components/shell/page-header";
import { ContentSkeleton } from "@/components/shell/page-skeleton";
import { getPublicEnv } from "@/lib/env";
import { requireMembership } from "@/lib/server/membership";
import { requireUser } from "@/lib/supabase/require-user";

import { AddInstallation } from "./add-installation";

export const metadata: Metadata = { title: "Add installation" };

// Reading the session is request-time data, so it happens inside Suspense (cacheComponents).
async function AddInstallationContent() {
  const user = await requireUser();
  const membership = await requireMembership(user.id);
  return (
    <AddInstallation
      organizationId={membership.organizationId}
      dashboardUrl={getPublicEnv().NEXT_PUBLIC_SITE_URL}
    />
  );
}

export default function AddInstallationPage() {
  return (
    <>
      <PageHeader
        title="Add installation"
        description="Register a machine that will run Podded, then install the agent on it."
      />
      <Suspense fallback={<ContentSkeleton />}>
        <AddInstallationContent />
      </Suspense>
    </>
  );
}
