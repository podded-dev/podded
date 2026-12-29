import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";

import { NotConnectedNotice } from "@/components/installations/not-connected-notice";
import { PageHeader } from "@/components/shell/page-header";
import { PageSkeleton } from "@/components/shell/page-skeleton";
import { loadInstallationSettings } from "@/lib/settings/load";
import { isWorkspaceSettings } from "@/lib/settings/stored";
import { requireUser } from "@/lib/supabase/require-user";
import { TOOL_CATALOG } from "@/lib/tool-catalog";

import { PodsEditor } from "./pods-editor";

export const metadata: Metadata = { title: "Pods" };

// Route params and the session are request-time data, so they are read inside Suspense
// (cacheComponents).
async function PodsContent({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await requireUser();

  const loaded = await loadInstallationSettings(id);
  if (!loaded) notFound();
  const { installation, latest } = loaded;

  if (installation.mode === null) {
    return (
      <>
        <PageHeader title="Pods" />
        <NotConnectedNotice />
      </>
    );
  }

  // Pods are workspace mode settings: an installation that runs the chat app has none.
  if (installation.mode !== "workspaces") {
    return (
      <>
        <PageHeader title="Pods" />
        <p className="text-muted-foreground text-sm">
          This installation runs chat mode: it has models and groups, not pods.
        </p>
      </>
    );
  }

  return (
    <>
      <PageHeader
        title="Pods"
        description="The page sends intent only: the machine picks it up on its next poll and reports back."
      />
      <PodsEditor
        installationId={installation.id}
        tools={TOOL_CATALOG}
        initial={latest && isWorkspaceSettings(latest.settings) ? latest.settings : null}
        reported={installation.pods}
        baseVersion={latest?.version ?? null}
      />
    </>
  );
}

export default function PodsPage({ params }: PageProps<"/installations/[id]/pods">) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <PodsContent params={params} />
    </Suspense>
  );
}
