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

import { loadBlockedHosts } from "./load-blocked-hosts";
import { RolesEditor } from "./roles-editor";

export const metadata: Metadata = { title: "Roles" };

// Route params and the session are request-time data, so they are read inside Suspense
// (cacheComponents).
async function RolesContent({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await requireUser();

  const loaded = await loadInstallationSettings(id);
  if (!loaded) notFound();
  const { installation, latest } = loaded;

  if (installation.mode === null) {
    return (
      <>
        <PageHeader title="Roles" />
        <NotConnectedNotice />
      </>
    );
  }

  // Roles are workspace mode settings: an installation that runs the chat app has models instead.
  if (installation.mode !== "workspaces") {
    return (
      <>
        <PageHeader title="Roles" />
        <p className="text-muted-foreground text-sm">
          This installation runs chat mode: it has models and groups, not roles.
        </p>
      </>
    );
  }

  const { blockedHosts, dismissals, applied } = await loadBlockedHosts(installation.id);

  return (
    <>
      <PageHeader
        title="Roles"
        description={
          latest
            ? `Editing from version ${latest.version}. Each change is saved as a new version.`
            : "No roles saved yet. The first role you save creates version 1."
        }
      />
      <RolesEditor
        installationId={installation.id}
        tools={TOOL_CATALOG}
        initial={latest && isWorkspaceSettings(latest.settings) ? latest.settings : null}
        baseVersion={latest?.version ?? null}
        hardware={installation.hardware}
        blockedHosts={blockedHosts}
        dismissals={dismissals}
        applied={applied}
      />
    </>
  );
}

export default function RolesPage({ params }: PageProps<"/installations/[id]/roles">) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <RolesContent params={params} />
    </Suspense>
  );
}
