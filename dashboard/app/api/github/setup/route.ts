import { NextResponse } from "next/server";

import { getPublicEnv } from "@/lib/env";
import {
  completeGitHubConnect,
  type ConnectErrorCode,
  GitHubConnectError,
} from "@/lib/server/github-connect";
import { createServerSupabase } from "@/lib/supabase/server";

/** The page that started the connect, and where every outcome is shown. */
const GITHUB_PAGE_PATH = "/github";

/** GitHub installation ids are positive integers; anything else is not one GitHub sent. */
const INSTALLATION_ID = /^[1-9][0-9]{0,15}$/;

/**
 * The App's setup URL (docs/specs/previews.md §4.3): GitHub redirects the user here after they
 * install or configure the App, with `installation_id`, `setup_action`, the OAuth `code` and the
 * `state` the dashboard made. Every outcome redirects to the GitHub page with the configured site
 * URL, never the request's host.
 */
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const siteUrl = getPublicEnv().NEXT_PUBLIC_SITE_URL;
  const done = (query: string) =>
    NextResponse.redirect(new URL(`${GITHUB_PAGE_PATH}?${query}`, siteUrl));
  const refuse = (code: ConnectErrorCode) => done(`error=${code}`);

  const supabase = await createServerSupabase();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.redirect(new URL("/login", siteUrl));

  if (params.has("error")) return refuse("cancelled");

  const state = params.get("state");
  // "Configure" on GitHub, not started from the dashboard: nothing to link, nothing to change.
  if (!state && params.get("setup_action") === "update")
    return NextResponse.redirect(new URL(GITHUB_PAGE_PATH, siteUrl));
  if (!state) return refuse("invalid_state");

  const installationId = params.get("installation_id") ?? "";
  const code = params.get("code");
  if (!INSTALLATION_ID.test(installationId)) return refuse("not_yours");
  if (!code) return refuse("failed");

  try {
    await completeGitHubConnect({
      userId: user.id,
      state,
      code,
      installationId: Number(installationId),
    });
    return done("connected=1");
  } catch (error) {
    if (error instanceof GitHubConnectError) return refuse(error.code);
    // Never the error itself: it can name hosts, and it comes from code that held a token.
    console.error("GitHub connect failed");
    return refuse("failed");
  }
}
