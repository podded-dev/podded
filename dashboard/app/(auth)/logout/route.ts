import { NextResponse } from "next/server";

import { getPublicEnv } from "@/lib/env";
import { createServerSupabase } from "@/lib/supabase/server";

/**
 * Logs out of this device only: Supabase would otherwise log the person out everywhere. The account
 * page has a button for the other devices. POST only (a form in the app shell posts here), so a link or an image tag on another
 * site cannot log someone out by loading a URL. 303 turns the browser's POST into a GET of the landing
 * page, or of /login when no landing page is configured.
 */
export async function POST() {
  try {
    const supabase = await createServerSupabase();
    await supabase.auth.signOut({ scope: "local" });
  } catch {
    // Even if Supabase cannot be reached, send the visitor away: the cookie is cleared locally.
  }
  const { NEXT_PUBLIC_LANDING_URL, NEXT_PUBLIC_SITE_URL } = getPublicEnv();
  return NextResponse.redirect(
    NEXT_PUBLIC_LANDING_URL ?? new URL("/login", NEXT_PUBLIC_SITE_URL),
    303,
  );
}
