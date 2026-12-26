import "server-only";

import type { User } from "@supabase/supabase-js";
import { redirect } from "next/navigation";

import { LOGIN_PATH } from "./route-access";
import { createServerSupabase } from "./server";

/**
 * For server components behind login: returns the verified user, or redirects to /login.
 * The proxy already redirects logged-out visitors, this is the second check next to the data.
 */
export async function requireUser(): Promise<User> {
  const supabase = await createServerSupabase();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) redirect(LOGIN_PATH);
  return user;
}
