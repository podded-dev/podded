import "server-only";

import { createClient, type AuthError } from "@supabase/supabase-js";

import { getPublicEnv } from "@/lib/env";

/**
 * Checks a person's current password: null when it is right, Supabase's error otherwise.
 *
 * Supabase only checks the current password on a password change when a project setting is on, so
 * this logs in with it instead, which does not depend on the setting. It uses a client of its own
 * that stores nothing: the visitor's session and cookies are untouched, and the session this opens
 * is closed at once.
 */
export async function checkPassword(email: string, password: string): Promise<AuthError | null> {
  const env = getPublicEnv();
  const supabase = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) return error;
  await supabase.auth.signOut({ scope: "local" });
  return null;
}
