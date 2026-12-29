import { Suspense } from "react";

import { PageSkeleton } from "@/components/shell/page-skeleton";
import { loadArchivedAt } from "@/lib/installations/load-archived";

import { ArchivedInstallation } from "./archived-installation";

// Route params and the session are request-time data, so they are read inside Suspense
// (cacheComponents).
async function ArchivedOrNot({
  params,
  children,
}: {
  params: Promise<{ id: string }>;
  children: React.ReactNode;
}) {
  const { id } = await params;
  const archivedAt = await loadArchivedAt(id);
  if (archivedAt === null) return children;
  return (
    <ArchivedInstallation installationId={id} archivedAt={archivedAt}>
      {children}
    </ArchivedInstallation>
  );
}

/** Around every page of one installation: an archived one is marked and read-only, here for all of them. */
export default function InstallationLayout({
  children,
  params,
}: LayoutProps<"/installations/[id]">) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <ArchivedOrNot params={params}>{children}</ArchivedOrNot>
    </Suspense>
  );
}
