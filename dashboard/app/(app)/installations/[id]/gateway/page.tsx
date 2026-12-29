import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";

import { NotConnectedNotice } from "@/components/installations/not-connected-notice";
import { PageHeader } from "@/components/shell/page-header";
import { PageSkeleton } from "@/components/shell/page-skeleton";
import { requireMembership } from "@/lib/server/membership";
import { loadInstallationSettings } from "@/lib/settings/load";
import { isWorkspaceSettings } from "@/lib/settings/stored";
import { requireUser } from "@/lib/supabase/require-user";

import { loadProviderKey } from "../keys/load-keys";
import { GatewayEditor } from "./gateway-editor";

export const metadata: Metadata = { title: "Model gateway" };

// Route params and the session are request-time data, so they are read inside Suspense
// (cacheComponents).
async function GatewayContent({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await requireUser();

  const loaded = await loadInstallationSettings(id);
  if (!loaded) notFound();
  const { installation, latest } = loaded;

  if (installation.mode === null) {
    return (
      <>
        <PageHeader title="Model gateway" />
        <NotConnectedNotice />
      </>
    );
  }

  // A gateway is for pods: an installation that runs the chat app has its own models instead.
  if (installation.mode !== "workspaces") {
    return (
      <>
        <PageHeader title="Model gateway" />
        <p className="text-muted-foreground text-sm">
          This installation runs chat mode: it has its own models, not pods, so no gateway.
        </p>
      </>
    );
  }

  // The provider key's status, as on Keys & access, where it is entered: never the key, which the
  // dashboard cannot read.
  const settings = latest && isWorkspaceSettings(latest.settings) ? latest.settings : null;
  const membership = await requireMembership(user.id);
  const { view } = await loadProviderKey({
    installationId: installation.id,
    userId: user.id,
    settings,
    canManage: membership.role === "owner" || membership.role === "admin",
  });

  return (
    <>
      <PageHeader
        title="Model gateway"
        description="Run Codex in your pods on an open model, through a gateway on this machine."
      />
      <GatewayEditor
        installationId={installation.id}
        initial={settings}
        baseVersion={latest?.version ?? null}
        keyStatus={view.status}
      />
    </>
  );
}

export default function GatewayPage({ params }: PageProps<"/installations/[id]/gateway">) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <GatewayContent params={params} />
    </Suspense>
  );
}
