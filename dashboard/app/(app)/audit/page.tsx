import type { Metadata } from "next";
import { Suspense } from "react";

import { PageHeader } from "@/components/shell/page-header";
import { ContentSkeleton } from "@/components/shell/page-skeleton";
import { requireMembership } from "@/lib/server/membership";
import { requireUser } from "@/lib/supabase/require-user";

import { AuditList } from "./audit-list";
import { loadAudit } from "./load-audit";

export const metadata: Metadata = { title: "Audit log" };

/** A query value that was repeated ("?page=1&page=2") is ignored rather than guessed at. */
function single(value: string | string[] | undefined): string | undefined {
  return typeof value === "string" ? value : undefined;
}

// The session and the query string are request-time data, so they are read inside Suspense
// (cacheComponents).
async function AuditContent({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const query = await searchParams;
  const user = await requireUser();
  const membership = await requireMembership(user.id);
  const audit = await loadAudit(membership.organizationId, {
    action: single(query.action),
    page: single(query.page),
  });
  return <AuditList audit={audit} />;
}

export default function AuditPage({ searchParams }: PageProps<"/audit">) {
  return (
    <>
      <PageHeader
        title="Audit log"
        description="Who changed what in your organization, newest first. Entries cannot be edited or deleted."
      />
      <Suspense fallback={<ContentSkeleton />}>
        <AuditContent searchParams={searchParams} />
      </Suspense>
    </>
  );
}
