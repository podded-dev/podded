import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";

import { AttentionList } from "@/components/installations/attention-list";
import { ChatAppBlock } from "@/components/installations/chat-app-block";
import { NotReportedNotice } from "@/components/installations/not-reported";
import { PodsBlock } from "@/components/installations/pods-block";
import { ReleaseBlock } from "@/components/installations/release-block";
import { SelfcheckTable } from "@/components/installations/selfcheck-table";
import { StatusTiles } from "@/components/installations/status-tiles";
import { StatusTimeline } from "@/components/installations/status-timeline";
import { MenuInStep } from "@/components/shell/menu-in-step";
import { PageHeader } from "@/components/shell/page-header";
import { PageSkeleton } from "@/components/shell/page-skeleton";
import { getDisplayState } from "@/lib/installation-state";
import { attentionCounts } from "@/lib/installations/attention";
import { formatLastSeen, formatMode, formatUtcDateTime } from "@/lib/installations/format";
import { loadAttention } from "@/lib/installations/load-attention";
import { loadInstallationDetail } from "@/lib/installations/load-detail";
import { installationRelease } from "@/lib/installations/release";
import { readInstallScriptConfig } from "@/lib/install-script/build";
import { requireUser } from "@/lib/supabase/require-user";

import { ArchiveButton } from "./archive-button";
import { RevokeButton } from "./revoke-button";

export const metadata: Metadata = { title: "Installation" };

// Route params and the session are request-time data, so they are read inside Suspense
// (cacheComponents).
async function DetailContent({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await requireUser();

  const [detail, attention] = await Promise.all([loadInstallationDetail(id), loadAttention()]);
  if (!detail) notFound();
  // After the data: reading the clock earlier would make the page time-dependent while prerendering.
  const now = new Date();

  const { installation, timeline } = detail;
  const display = getDisplayState(installation, now);
  const newest = timeline[0];
  const needed = attention.get(installation.id) ?? [];
  // The release this dashboard offers is the same one /install.sh serves, read at request time.
  const release = installationRelease({
    running: installation.release_version,
    offered: readInstallScriptConfig(process.env)?.version ?? null,
    target: installation.target_release_version,
    targetAt: installation.target_release_at,
  });

  return (
    <>
      <PageHeader
        title={installation.name}
        description={
          installation.revoked_at
            ? `Access revoked on ${formatUtcDateTime(installation.revoked_at)}. To connect the machine again, add a new installation.`
            : undefined
        }
        // Revoke, then archive; once archived, the layout around this page offers to restore it.
        actions={
          installation.archived_at ? undefined : installation.revoked_at ? (
            <ArchiveButton installationId={installation.id} name={installation.name} />
          ) : (
            <RevokeButton installationId={installation.id} name={installation.name} />
          )
        }
      />
      <MenuInStep attention={{ [installation.id]: attentionCounts(needed) }} />
      <AttentionList items={needed} />
      <div className="space-y-8">
        <StatusTiles
          state={display}
          mode={formatMode(installation.mode)}
          lastSeen={formatLastSeen(installation.last_seen_at, now)}
          lastSeenAt={installation.last_seen_at}
          apply={{
            desiredVersion: detail.desiredVersion,
            appliedVersion: installation.applied_version,
            state: display === "offline" ? "offline" : installation.state,
            error: newest?.state === "error" ? newest.error : null,
          }}
          applyMessage={
            display !== "offline" && installation.state === "error"
              ? (newest?.error?.message ?? null)
              : null
          }
          release={release}
          agentVersion={installation.agent_version}
          chartVersion={installation.chart_version}
          selfcheck={detail.selfcheck}
        />
        {/* Workspace mode has pods instead of the chat app; a machine that has not reported has neither yet. */}
        {installation.mode === null ? <NotReportedNotice /> : null}
        {installation.mode === "workspaces" ? <PodsBlock pods={installation.pods} /> : null}
        {installation.mode === "chat" ? <ChatAppBlock chatUrl={installation.chat_url} /> : null}
        <ReleaseBlock
          installationId={installation.id}
          name={installation.name}
          release={release}
          now={now}
        />
        <SelfcheckTable selfcheck={detail.selfcheck} />
        <StatusTimeline reports={timeline} />
      </div>
    </>
  );
}

export default function InstallationPage({ params }: PageProps<"/installations/[id]">) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <DetailContent params={params} />
    </Suspense>
  );
}
