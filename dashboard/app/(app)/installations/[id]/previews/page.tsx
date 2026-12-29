import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";

import { NotConnectedNotice } from "@/components/installations/not-connected-notice";
import { PageHeader } from "@/components/shell/page-header";
import { Button } from "@/components/ui/button";
import { PageSkeleton } from "@/components/shell/page-skeleton";
import { listPreviews, tunnelState } from "@/lib/preview-list";
import { getGitHubAppEnv } from "@/lib/server/github-app";
import { type AppRepositories, listAppRepositories } from "@/lib/server/github-repos";
import { requireMembership } from "@/lib/server/membership";
import { previewRepoChoices } from "@/lib/settings/preview-repos";
import { loadInstallationSettings } from "@/lib/settings/load";
import { isWorkspaceSettings } from "@/lib/settings/stored";
import { requireUser } from "@/lib/supabase/require-user";

import { connectGitHub } from "../../../github/actions";
import { type GitHubAccount, loadPreviewsPage } from "./load-previews";
import { PODDED_YAML_TEMPLATE } from "./podded-template";
import { PreviewList } from "./preview-list";
import { PreviewsSettings } from "./previews-settings";

export const metadata: Metadata = { title: "Previews" };

const TUNNEL = {
  ok: "The tunnel is up: previews are reachable.",
  missing:
    "The machine has no tunnel token: previews run but cannot be reached. Run tunnel set-token on the machine.",
  unknown: "No preview runs yet, so the machine has not said whether its tunnel works.",
} as const;

function GitHubSection({ accounts, repos }: { accounts: GitHubAccount[]; repos: AppRepositories }) {
  const configured = getGitHubAppEnv() !== null;
  return (
    <section className="space-y-3 rounded-xl border p-6">
      <h2 className="text-base font-medium">GitHub</h2>
      {accounts.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          No GitHub account is connected, so no pull request can get a preview.
        </p>
      ) : (
        <ul className="text-sm">
          {accounts.map((account) => (
            <li key={account.installationId}>
              <span className="font-medium">{account.login}</span>
              {account.suspended ? (
                <span className="text-muted-foreground"> (suspended on GitHub)</span>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {repos.status === "ok" ? (
        <details className="text-sm">
          <summary className="cursor-pointer">
            The Podded App sees {repos.urls.length}{" "}
            {repos.urls.length === 1 ? "repository" : "repositories"}
          </summary>
          <ul className="text-muted-foreground mt-2 font-mono text-xs">
            {repos.urls.map((url) => (
              <li key={url}>{url}</li>
            ))}
          </ul>
        </details>
      ) : repos.status === "failed" ? (
        <p role="alert" className="text-destructive text-sm">
          GitHub could not be asked which repositories the App sees. Reload the page to try again.
        </p>
      ) : accounts.length > 0 ? (
        <p className="text-muted-foreground text-sm">
          The GitHub App&apos;s key is not configured on this dashboard, so its repositories cannot
          be listed.
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-4">
        <form action={connectGitHub}>
          <Button type="submit" variant="outline" disabled={!configured}>
            Connect GitHub
          </Button>
        </form>
        <Link href="/github" className="text-sm underline underline-offset-2">
          GitHub connections
        </Link>
      </div>
    </section>
  );
}

// Route params and the session are request-time data, so they are read inside Suspense
// (cacheComponents).
async function PreviewsContent({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await requireUser();
  const membership = await requireMembership(user.id);

  const loaded = await loadInstallationSettings(id);
  if (!loaded) notFound();
  const { installation, latest } = loaded;

  if (installation.mode === null) {
    return (
      <>
        <PageHeader title="Previews" />
        <NotConnectedNotice />
      </>
    );
  }

  // Previews run like pods: an installation that runs the chat app has none.
  if (installation.mode !== "workspaces") {
    return (
      <>
        <PageHeader title="Previews" />
        <p className="text-muted-foreground text-sm">
          This installation runs chat mode: previews run like pods, on a workspace installation.
        </p>
      </>
    );
  }

  const settings = latest && isWorkspaceSettings(latest.settings) ? latest.settings : null;
  const page = await loadPreviewsPage(installation.id);
  const active = page.github.filter((account) => !account.suspended);
  const appRepos: AppRepositories =
    active.length === 0
      ? { status: "ok", urls: [] }
      : await listAppRepositories(active.map((account) => account.installationId));
  const now = new Date();
  const previews = listPreviews(page.rows, settings?.previews, now);
  const tunnel = tunnelState(previews);

  return (
    <>
      <PageHeader
        title="Previews"
        description="Each open pull request of a chosen repository runs on this machine, behind your company login."
      />
      <div className="space-y-10">
        <section aria-labelledby="previews-live" className="space-y-3">
          <h2 id="previews-live" className="text-lg font-semibold">
            Pull requests
          </h2>
          <PreviewList
            installationId={installation.id}
            previews={previews}
            canManage={membership.role === "owner" || membership.role === "admin"}
            now={now.toISOString()}
          />
        </section>

        <section aria-labelledby="previews-settings" className="space-y-6">
          <h2 id="previews-settings" className="text-lg font-semibold">
            Settings
          </h2>
          <GitHubSection accounts={page.github} repos={appRepos} />

          <section className="space-y-3 rounded-xl border p-6">
            <h3 className="text-base font-medium">Tunnel</h3>
            <p
              role={tunnel === "missing" ? "alert" : "status"}
              data-tunnel={tunnel}
              className="text-sm"
            >
              {TUNNEL[tunnel]}
            </p>
            <ol className="text-muted-foreground list-decimal space-y-1 pl-5 text-sm">
              <li>Add a domain kept for previews to your Cloudflare account.</li>
              <li>
                In Zero Trust, create a tunnel and give it the public hostname{" "}
                <code>*.your-domain</code> →{" "}
                <code>http://preview-router.private-ai-tunnel.svc.cluster.local:80</code>, with
                Access JWT validation on.
              </li>
              <li>
                Add an Access application for <code>*.your-domain</code> that allows your
                reviewers&apos; group.
              </li>
              <li>
                On the machine:{" "}
                <code>
                  sudo python3 /opt/private-ai/agent/private_ai_agent.py tunnel set-token &lt; token
                </code>
                . The token never goes through this dashboard.
              </li>
            </ol>
          </section>

          {settings ? (
            <PreviewsSettings
              installationId={installation.id}
              initial={settings}
              baseVersion={latest?.version ?? null}
              choices={previewRepoChoices(
                settings.roles,
                page.access,
                appRepos.status === "ok" ? appRepos.urls : [],
              )}
            />
          ) : (
            <p className="text-muted-foreground text-sm">
              Previews run under a role, so{" "}
              <Link href={`/installations/${installation.id}/roles`} className="underline">
                create a role first
              </Link>
              .
            </p>
          )}
        </section>

        <section aria-labelledby="previews-template" className="space-y-3">
          <h2 id="previews-template" className="text-lg font-semibold">
            podded.yaml
          </h2>
          <p className="text-muted-foreground text-sm">
            Put this at the root of the repository and adapt it. It only says how to run the
            application: tools, hosts and memory come from the role.
          </p>
          <pre className="bg-muted overflow-x-auto rounded-xl p-4 font-mono text-xs">
            {PODDED_YAML_TEMPLATE}
          </pre>
        </section>
      </div>
    </>
  );
}

export default function PreviewsPage({ params }: PageProps<"/installations/[id]/previews">) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <PreviewsContent params={params} />
    </Suspense>
  );
}
