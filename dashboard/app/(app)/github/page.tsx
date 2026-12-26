import type { Metadata } from "next";
import { Suspense } from "react";
import { z } from "zod";

import { PageHeader } from "@/components/shell/page-header";
import { Button } from "@/components/ui/button";
import { ContentSkeleton } from "@/components/shell/page-skeleton";
import { getGitHubAppEnv } from "@/lib/server/github-app";
import { requireMembership } from "@/lib/server/membership";
import { requireUser } from "@/lib/supabase/require-user";
import { createServerSupabase } from "@/lib/supabase/server";

import { connectGitHub } from "./actions";
import { connectNotice } from "./connect-notice";

export const metadata: Metadata = { title: "GitHub" };

const installationRow = z.object({
  installation_id: z.number(),
  account_login: z.string(),
  account_type: z.enum(["Organization", "User"]),
  suspended_at: z.string().nullable(),
});

/** The organization's connected GitHub accounts, read as the user: row level security decides. */
async function loadConnected() {
  const supabase = await createServerSupabase();
  const { data, error } = await supabase
    .from("github_installations")
    .select("installation_id, account_login, account_type, suspended_at")
    .order("created_at", { ascending: true });
  if (error) throw new Error("Could not load the GitHub connection.");
  const parsed = z.array(installationRow).safeParse(data);
  if (!parsed.success) throw new Error("Could not load the GitHub connection.");
  return parsed.data;
}

// The session and the query string are request-time data, so they are read inside Suspense
// (cacheComponents).
async function GitHubContent({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const query = await searchParams;
  const user = await requireUser();
  await requireMembership(user.id);
  const connected = await loadConnected();
  const notice = connectNotice(query);
  const configured = getGitHubAppEnv() !== null;

  return (
    <div className="max-w-2xl space-y-6">
      {notice ? (
        <p
          role={notice.kind === "error" ? "alert" : "status"}
          className={notice.kind === "error" ? "text-destructive text-sm" : "text-sm"}
        >
          {notice.message}
        </p>
      ) : null}

      <section className="space-y-3 rounded-xl border p-6">
        <h2 className="text-base font-medium">Connected accounts</h2>
        {connected.length === 0 ? (
          <p className="text-muted-foreground text-sm">No GitHub account is connected.</p>
        ) : (
          <ul className="divide-y text-sm">
            {connected.map((installation) => (
              <li key={installation.installation_id} className="flex justify-between py-2">
                <span className="font-medium">{installation.account_login}</span>
                <span className="text-muted-foreground">
                  {installation.suspended_at
                    ? "Suspended on GitHub"
                    : installation.account_type === "Organization"
                      ? "Organization"
                      : "Personal account"}
                </span>
              </li>
            ))}
          </ul>
        )}
        <form action={connectGitHub}>
          <Button type="submit" disabled={!configured}>
            Connect GitHub
          </Button>
        </form>
        {configured ? null : (
          <p className="text-muted-foreground text-sm">
            The GitHub App is not configured on this dashboard yet.
          </p>
        )}
      </section>

      <section className="text-muted-foreground space-y-2 text-sm">
        <h2 className="text-foreground text-base font-medium">What the Podded App can read</h2>
        <p>
          Pull requests (title, description, review comments and the changed files with their
          patches) and repository metadata, in the repositories you choose when you install it. It
          can create deployments, to show a preview link on a pull request. It cannot read your
          code, push, or reach your machines.
        </p>
        <p>
          The dashboard keeps only the account name and, per pull request, its repository, number,
          title, branch, commit and state.
        </p>
      </section>
    </div>
  );
}

export default function GitHubPage({ searchParams }: PageProps<"/github">) {
  return (
    <>
      <PageHeader
        title="GitHub"
        description="Connect the Podded GitHub App so pull requests can get a preview."
      />
      <Suspense fallback={<ContentSkeleton />}>
        <GitHubContent searchParams={searchParams} />
      </Suspense>
    </>
  );
}
