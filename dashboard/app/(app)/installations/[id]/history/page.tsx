import { History } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";

import { EmptyState } from "@/components/shell/empty-state";
import { PageHeader } from "@/components/shell/page-header";
import { buttonVariants } from "@/components/ui/button";
import { PageSkeleton } from "@/components/shell/page-skeleton";
import { requireUser } from "@/lib/supabase/require-user";

import { HistoryList } from "./history-list";
import { loadHistory } from "./load-history";
import { summarizeVersions } from "./summarize-versions";

export const metadata: Metadata = { title: "Settings history" };

// Route params and the session are request-time data, so they are read inside Suspense
// (cacheComponents).
async function HistoryContent({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await requireUser();

  const history = await loadHistory(id);
  if (!history) notFound();

  const settingsHref = `/installations/${history.installation.id}/settings`;
  const rows = summarizeVersions(history.versions, history.installation.mode);

  return (
    <>
      <PageHeader
        title="Settings history"
        description="Every version saved for this installation. Restoring one saves it as a new version: the history is never edited or deleted."
      />
      {rows.length === 0 ? (
        <EmptyState
          icon={<History className="size-8" />}
          title="No versions yet"
          description="Settings you save for this installation appear here."
          action={
            // A machine that has not reported has no settings page to send anyone to yet.
            history.installation.mode === null ? undefined : (
              <Link href={settingsHref} className={buttonVariants()}>
                Create the first version
              </Link>
            )
          }
        />
      ) : (
        <HistoryList installationId={history.installation.id} rows={rows} />
      )}
    </>
  );
}

export default function HistoryPage({ params }: PageProps<"/installations/[id]/history">) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <HistoryContent params={params} />
    </Suspense>
  );
}
