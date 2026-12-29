import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";

import { NotConnectedNotice } from "@/components/installations/not-connected-notice";
import { PageHeader } from "@/components/shell/page-header";
import { PageSkeleton } from "@/components/shell/page-skeleton";
import { applicationSecretsView } from "@/lib/installations/application-secrets";
import { mcpConnectionsView } from "@/lib/installations/mcp-connections";
import { repoKeyRows } from "@/lib/installations/repo-keys";
import { requireMembership } from "@/lib/server/membership";
import { loadInstallationSettings } from "@/lib/settings/load";
import { isWorkspaceSettings } from "@/lib/settings/stored";
import { requireUser } from "@/lib/supabase/require-user";

import { ApplicationSecretsSection } from "./application-secrets-section";
import { loadProviderKey } from "./load-keys";
import { loadMcpConnections } from "./load-mcp-connections";
import { MachineKeySection } from "./machine-key-section";
import { McpConnectionsSection } from "./mcp-connections-section";
import { ProviderKeySection } from "./provider-key-section";
import { RepositoriesSection } from "./repositories-section";
import {
  applicationSecretsStep,
  machineKeyStep,
  mcpConnectionsStep,
  providerKeyStep,
  repositoriesStep,
  TrustChain,
  type ChainStep,
} from "./trust-chain";

export const metadata: Metadata = { title: "Keys & access" };

// Route params and the session are request-time data, so they are read inside Suspense
// (cacheComponents).
async function KeysContent({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await requireUser();

  const loaded = await loadInstallationSettings(id);
  if (!loaded) notFound();
  const { installation, latest } = loaded;

  if (installation.mode === null) {
    return (
      <>
        <PageHeader title="Keys & access" />
        <NotConnectedNotice />
      </>
    );
  }

  // Deploy keys are for the roles' repositories, and the machine key and the provider key for its pods
  // and their gateway: an installation that runs the chat app has none of them.
  if (installation.mode !== "workspaces") {
    return (
      <>
        <PageHeader title="Keys & access" />
        <p className="text-muted-foreground text-sm">
          This installation runs chat mode: it has no roles, so no repositories to give access to.
        </p>
      </>
    );
  }

  const settings = latest && isWorkspaceSettings(latest.settings) ? latest.settings : null;
  const membership = await requireMembership(user.id);
  const canManage = membership.role === "owner" || membership.role === "admin";
  const {
    keys: page,
    machineKey,
    view: providerKey,
    removable,
  } = await loadProviderKey({
    installationId: installation.id,
    userId: user.id,
    settings,
    canManage,
  });

  const secrets = applicationSecretsView({
    secrets: settings?.applicationSecrets ?? [],
    stored: page.applicationSecrets,
    machineKey,
    reported: page.reportedSecrets,
    used: page.secretUses,
  });

  // Each pod's own token for the MCP servers of its role (#347), as stored and as the machine reports.
  const mcp = await loadMcpConnections(installation.id);
  const mcpRows = mcpConnectionsView({
    settings,
    stored: mcp.tokens,
    links: mcp.links,
    reported: page.reportedSecrets,
    now: new Date(),
  });

  // The chain the sections spell out, one glance per link: what each needs, or that it is fine.
  const repoRows = settings ? repoKeyRows(settings.roles, page.repos) : null;
  const steps: ChainStep[] = [
    { label: "Machine key", href: "#keys-machine-key", ...machineKeyStep(machineKey) },
    { label: "Provider key", href: "#keys-provider-key", ...providerKeyStep(providerKey.status) },
    ...(secrets.rows.length > 0
      ? [
          {
            label: "Application secrets",
            href: "#keys-application-secrets",
            ...applicationSecretsStep(secrets.rows.map((row) => row.status)),
          },
        ]
      : []),
    ...(mcpRows.length > 0
      ? [
          {
            label: "MCP connections",
            href: "#keys-mcp-connections",
            ...mcpConnectionsStep(
              mcpRows.flatMap((row) => row.servers.map((server) => server.status)),
            ),
          },
        ]
      : []),
    ...(repoRows
      ? [
          {
            label: "Repositories",
            href: "#keys-repositories",
            ...repositoriesStep(repoRows.map((row) => row.status)),
          },
        ]
      : []),
  ];

  return (
    <>
      <PageHeader
        title="Keys & access"
        description="Podded stores only public halves and values sealed for your machine: it can read none of these keys."
      />
      <TrustChain steps={steps} />
      <div className="space-y-10">
        <MachineKeySection
          installationId={installation.id}
          state={machineKey}
          canManage={canManage}
        />
        <ProviderKeySection
          installationId={installation.id}
          view={providerKey}
          removable={removable}
          canManage={canManage}
        />
        <ApplicationSecretsSection
          installationId={installation.id}
          settings={settings}
          baseVersion={latest?.version ?? null}
          rows={secrets.rows}
          sealing={secrets.sealing}
          versions={secrets.versions}
          canManage={canManage}
        />
        <McpConnectionsSection
          installationId={installation.id}
          rows={mcpRows}
          canManage={canManage}
        />
        {repoRows ? (
          <RepositoriesSection rows={repoRows} lastSeenAt={page.lastSeenAt} now={new Date()} />
        ) : (
          <p className="text-muted-foreground text-sm">
            Repositories come with roles, so{" "}
            <Link href={`/installations/${installation.id}/roles`} className="underline">
              create a role first
            </Link>
            .
          </p>
        )}
      </div>
    </>
  );
}

export default function KeysPage({ params }: PageProps<"/installations/[id]/keys">) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <KeysContent params={params} />
    </Suspense>
  );
}
