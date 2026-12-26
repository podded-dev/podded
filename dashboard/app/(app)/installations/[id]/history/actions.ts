"use server";

import { revalidatePath } from "next/cache";

import { redact } from "@/lib/server/redact";
import * as settings from "@/lib/server/settings";
import { createServerSupabase } from "@/lib/supabase/server";

import type { RestoreSettingsResult } from "./action-results";

const SESSION_ENDED = "Your session has ended. Sign in again.";
const SOMETHING_WENT_WRONG = "Something went wrong. Try again.";

/** The logged-in user's id, verified with Supabase (not read from a cookie), or null. */
async function currentUserId(): Promise<string | null> {
  const supabase = await createServerSupabase();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  return user?.id ?? null;
}

function refresh(installationId: string) {
  revalidatePath("/installations");
  revalidatePath(`/installations/${installationId}/settings`);
  revalidatePath(`/installations/${installationId}/roles`);
  revalidatePath(`/installations/${installationId}/history`);
}

/**
 * Restores an old settings version as a NEW version (history is never edited). Only an owner or
 * admin of the installation's organization may; the check and the write happen in
 * lib/server/settings. `baseVersion` is the latest version the page showed: a newer one saved since
 * then refuses the restore.
 */
export async function restoreSettings(
  installationId: string,
  version: number,
  baseVersion: number | null,
): Promise<RestoreSettingsResult> {
  try {
    const userId = await currentUserId();
    if (!userId) return { status: "error", message: SESSION_ENDED };

    const restored = await settings.restoreSettings({
      userId,
      installationId,
      version,
      baseVersion,
    });
    refresh(installationId);
    return { status: "ok", version: restored.version };
  } catch (error) {
    if (error instanceof settings.SettingsError) {
      // "audit_failed" still saved a version: refresh so the page shows it.
      if (error.code === "audit_failed") refresh(installationId);
      return { status: "error", message: error.message };
    }
    console.error("restoreSettings failed:", redact(error));
    return { status: "error", message: SOMETHING_WENT_WRONG };
  }
}
