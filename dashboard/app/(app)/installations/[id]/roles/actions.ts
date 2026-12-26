"use server";

import { revalidatePath } from "next/cache";

import {
  BlockedHostError,
  dismissBlockedHost as dismiss,
  followRenamedRole as follow,
} from "@/lib/server/blocked-hosts";
import { redact } from "@/lib/server/redact";
import { createServerSupabase } from "@/lib/supabase/server";

export type BlockedHostActionResult = { status: "ok" } | { status: "error"; message: string };

const SESSION_ENDED = "Your session has ended. Sign in again.";
const SOMETHING_WENT_WRONG = "Something went wrong. Try again.";

/** Runs `write` as the logged-in user (verified with Supabase, not read from a cookie). */
async function run(
  name: string,
  installationId: string,
  write: (userId: string) => Promise<void>,
): Promise<BlockedHostActionResult> {
  try {
    const supabase = await createServerSupabase();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return { status: "error", message: SESSION_ENDED };
    await write(user.id);
    revalidatePath(`/installations/${installationId}/roles`);
    return { status: "ok" };
  } catch (error) {
    if (error instanceof BlockedHostError) return { status: "error", message: error.message };
    console.error(`${name} failed:`, redact(error));
    return { status: "error", message: SOMETHING_WENT_WRONG };
  }
}

/**
 * Dismisses a host the egress proxy refused a role's pods (#315), through `through`, the last time the
 * page showed for it: it shows again once a pod is refused it after that. Allows nothing. Only an owner
 * or admin of the installation's organization may.
 */
export async function dismissBlockedHost(
  installationId: string,
  role: string,
  host: string,
  through: string,
): Promise<BlockedHostActionResult> {
  return run("dismissBlockedHost", installationId, (userId) =>
    dismiss({ userId, installationId, role, host, through }),
  );
}

/**
 * Keeps the hosts dismissed for a role under its new name, once a version renaming it was saved. Only an
 * owner or admin of the installation's organization may.
 */
export async function followRenamedRole(
  installationId: string,
  from: string,
  to: string,
): Promise<BlockedHostActionResult> {
  return run("followRenamedRole", installationId, (userId) =>
    follow({ userId, installationId, from, to }),
  );
}
