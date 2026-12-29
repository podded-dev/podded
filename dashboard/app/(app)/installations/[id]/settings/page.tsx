import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";

import { NotConnectedNotice } from "@/components/installations/not-connected-notice";
import { PageHeader } from "@/components/shell/page-header";
import { PageSkeleton } from "@/components/shell/page-skeleton";
import { listCatalog } from "@/lib/catalog";
import { defaultSettings } from "@/lib/settings/defaults";
import { loadInstallationSettings } from "@/lib/settings/load";
import { isWorkspaceSettings } from "@/lib/settings/stored";
import { requireUser } from "@/lib/supabase/require-user";

import { SettingsEditor } from "./settings-editor";

export const metadata: Metadata = { title: "Settings" };

// Route params and the session are request-time data, so they are read inside Suspense
// (cacheComponents).
async function SettingsContent({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await requireUser();

  const loaded = await loadInstallationSettings(id);
  if (!loaded) notFound();

  if (loaded.installation.mode === null) {
    return (
      <>
        <PageHeader title="Settings" />
        <NotConnectedNotice />
      </>
    );
  }

  // Models and groups are chat mode settings: an installation that runs pods has none.
  if (loaded.installation.mode === "workspaces") {
    return (
      <>
        <PageHeader title="Settings" />
        <p className="text-muted-foreground text-sm">
          This installation runs workspace mode: it hosts no models, so there are no models or
          groups to set. Its settings are its{" "}
          <Link href={`/installations/${loaded.installation.id}/roles`} className="underline">
            roles
          </Link>
          .
        </p>
      </>
    );
  }
  const catalog = listCatalog();

  const saved = loaded.latest?.settings;
  const initial = saved && !isWorkspaceSettings(saved) ? saved : defaultSettings(catalog);
  if (!initial) {
    return (
      <p className="text-muted-foreground text-sm">
        The model catalog has no chat or embedding model yet, so settings cannot be created.
      </p>
    );
  }

  return (
    <>
      <PageHeader
        title="Settings"
        description={
          loaded.latest
            ? `Editing from version ${loaded.latest.version}. Saving creates a new version.`
            : "No settings saved yet. Saving creates version 1."
        }
      />
      <SettingsEditor
        installationId={loaded.installation.id}
        catalog={catalog}
        hardware={loaded.installation.hardware}
        initial={initial}
        baseVersion={loaded.latest?.version ?? null}
      />
    </>
  );
}

export default function SettingsPage({ params }: PageProps<"/installations/[id]/settings">) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <SettingsContent params={params} />
    </Suspense>
  );
}
