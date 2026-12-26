import "server-only";

import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";

import { getPublicEnv } from "@/lib/env";

/**
 * Supabase client for server components, server actions and route handlers.
 * Acts as the logged-in user (anon key plus the session cookie), so row level security applies.
 */
export async function createServerSupabase() {
  // Cookies first: reading them marks this work as per-request, so `next build` skips it instead of
  // running it while prerendering. Reading the environment first would throw during a build that
  // has no environment variables (CI) before Next gets the chance.
  const cookieStore = await cookies();
  const env = getPublicEnv();

  return createServerClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY, {
    cookies: {
      getAll: () => cookieStore.getAll(),
      setAll(cookiesToSet) {
        try {
          cookiesToSet.forEach(({ name, value, options }) => cookieStore.set(name, value, options));
        } catch {
          // Server components cannot set cookies. The proxy refreshes the session on every request,
          // so ignoring this here is safe.
        }
      },
    },
  });
}
