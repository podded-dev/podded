import "server-only";

import { createClient } from "@supabase/supabase-js";

import { getServerEnv } from "./env";

/**
 * Supabase client with the service-role key: it bypasses row level security. Use it only in
 * server code, after checking in code that the caller may do the thing. Never pass it, or anything
 * read with it that the user may not see, to a client component.
 */
export function createAdminClient() {
  const env = getServerEnv();
  return createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}
