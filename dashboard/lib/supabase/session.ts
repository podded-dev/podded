import { createServerClient } from "@supabase/ssr";
import type { User } from "@supabase/supabase-js";
import { NextResponse, type NextRequest } from "next/server";

import { getPublicEnv } from "@/lib/env";

type SessionResult = { response: NextResponse; user: User | null };

/**
 * Used by the proxy. Refreshes the Supabase session cookie when it is about to expire and returns
 * the verified user (or null). The returned response carries the refreshed cookies, so it must be
 * the one sent back, or its cookies copied onto any redirect (see `redirectWithCookies`).
 */
export async function updateSession(request: NextRequest): Promise<SessionResult> {
  let response = NextResponse.next({ request });

  // No Supabase cookie means nobody is logged in: skip the network call to Supabase.
  if (!request.cookies.getAll().some((cookie) => cookie.name.startsWith("sb-"))) {
    return { response, user: null };
  }

  const env = getPublicEnv();
  const supabase = createServerClient(
    env.NEXT_PUBLIC_SUPABASE_URL,
    env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    {
      cookies: {
        getAll: () => request.cookies.getAll(),
        setAll(cookiesToSet, headers) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
          response = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            response.cookies.set(name, value, options),
          );
          // Cache-Control and friends: keep a CDN from caching a response that carries a fresh session.
          Object.entries(headers ?? {}).forEach(([key, value]) => response.headers.set(key, value));
        },
      },
    },
  );

  // getUser() asks Supabase to verify the token. getSession() would only trust the cookie.
  const {
    data: { user },
  } = await supabase.auth.getUser();

  return { response, user };
}

/** A redirect that keeps the cookies the session refresh just set. */
export function redirectWithCookies(url: URL, from: NextResponse): NextResponse {
  const redirect = NextResponse.redirect(url);
  from.cookies.getAll().forEach((cookie) => redirect.cookies.set(cookie));
  return redirect;
}
