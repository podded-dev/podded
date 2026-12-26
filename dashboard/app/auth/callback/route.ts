import { cookies } from "next/headers";
import { NextResponse } from "next/server";

import { getPublicEnv } from "@/lib/env";
import { createServerSupabase } from "@/lib/supabase/server";

import { GOOGLE_FLOW_COOKIE } from "../../(auth)/google-flow";
import {
  GOOGLE_CANCELLED_ERROR,
  GOOGLE_FAILED_ERROR,
  INVALID_LINK_ERROR,
} from "../../(auth)/login-notice";
import { safeNextPath } from "./next-path";

/**
 * Landing point of the links in Supabase emails (confirm signup, reset password) and of Google
 * sign-in. Exchanges the
 * one-time code for a session cookie, then redirects. Redirects use the configured site URL, not
 * the request's host, so a forged Host header cannot steer them.
 */
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const siteUrl = getPublicEnv().NEXT_PUBLIC_SITE_URL;
  const cookieStore = await cookies();
  const viaGoogle = cookieStore.has(GOOGLE_FLOW_COOKIE);
  const fail = (error: string) => {
    const response = NextResponse.redirect(new URL(`/login?error=${error}`, siteUrl));
    if (viaGoogle) response.cookies.delete({ name: GOOGLE_FLOW_COOKIE, path: "/auth/callback" });
    return response;
  };
  // A failure after "Continue with Google" says so; anything else is about an emailed link.
  const invalidLink = () => fail(viaGoogle ? GOOGLE_FAILED_ERROR : INVALID_LINK_ERROR);

  const code = searchParams.get("code");
  if (searchParams.get("error") === "access_denied" && viaGoogle) {
    return fail(GOOGLE_CANCELLED_ERROR);
  }
  if (!code || searchParams.has("error")) return invalidLink();

  try {
    const supabase = await createServerSupabase();
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (error) return invalidLink();
  } catch {
    return invalidLink();
  }

  // The same destination as an email sign-in. A visitor with no organization yet is sent on to
  // /onboarding by the app layout, whichever way they signed in.
  const response = NextResponse.redirect(new URL(safeNextPath(searchParams.get("next")), siteUrl));
  if (viaGoogle) response.cookies.delete({ name: GOOGLE_FLOW_COOKIE, path: "/auth/callback" });
  return response;
}
