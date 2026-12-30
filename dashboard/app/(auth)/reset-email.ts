import "server-only";

import type { AuthError } from "@supabase/supabase-js";

import { getPublicEnv } from "@/lib/env";
import { createServerSupabase } from "@/lib/supabase/server";

/** Emails a link that signs its reader in and lands on the page where they choose a password. */
export async function sendResetEmail(email: string): Promise<AuthError | null> {
  const supabase = await createServerSupabase();
  const { error } = await supabase.auth.resetPasswordForEmail(email, {
    redirectTo: new URL("/auth/callback?next=/reset-password", getPublicEnv().NEXT_PUBLIC_SITE_URL)
      .href,
  });
  return error;
}
