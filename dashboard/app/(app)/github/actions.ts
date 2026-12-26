"use server";

import { redirect } from "next/navigation";

import { GitHubConnectError, startGitHubConnect } from "@/lib/server/github-connect";
import { ONBOARDING_PATH, getMembership } from "@/lib/server/membership";
import { LOGIN_PATH } from "@/lib/supabase/route-access";
import { createServerSupabase } from "@/lib/supabase/server";

/**
 * "Connect GitHub": sends an owner or admin to the App's install page with a new single-use state.
 * GitHub brings them back to /api/github/setup. A refusal is shown on the GitHub page.
 */
export async function connectGitHub(): Promise<void> {
  const supabase = await createServerSupabase();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect(LOGIN_PATH);
  const membership = await getMembership(user.id);
  if (!membership) redirect(ONBOARDING_PATH);

  let destination: string;
  try {
    destination = await startGitHubConnect({ userId: user.id, orgId: membership.organizationId });
  } catch (error) {
    if (!(error instanceof GitHubConnectError)) console.error("GitHub connect could not start");
    redirect(`/github?error=${error instanceof GitHubConnectError ? error.code : "failed"}`);
  }
  redirect(destination);
}
