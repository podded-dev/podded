"use server";

import { revalidatePath } from "next/cache";

import { redact } from "@/lib/server/redact";
import * as settings from "@/lib/server/settings";
import { createServerSupabase } from "@/lib/supabase/server";

import type { SaveSettingsResult } from "./action-results";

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

/** The pages that show the latest version: the settings, or roles and pods, depending on the mode. */
function refresh(installationId: string) {
  revalidatePath("/installations");
  revalidatePath(`/installations/${installationId}/settings`);
  revalidatePath(`/installations/${installationId}/roles`);
  revalidatePath(`/installations/${installationId}/pods`);
}

/**
 * Saves the settings of an installation as its next version. Only an owner or admin of its
 * organization may; the check, the validation and the write happen in lib/server/settings. The
 * settings arrive as unknown data and are validated there with the contract of the installation's
 * mode: models and groups, or roles and pods (the roles page saves through here too).
 * `baseVersion` is the version the editor was opened on: a newer one saved since then refuses the
 * save.
 */
export async function saveSettings(
  installationId: string,
  baseVersion: number | null,
  value: unknown,
): Promise<SaveSettingsResult> {
  try {
    const userId = await currentUserId();
    if (!userId) return { status: "error", message: SESSION_ENDED };

    const { version } = await settings.saveSettings({
      userId,
      installationId,
      baseVersion,
      settings: value,
    });
    refresh(installationId);
    return { status: "ok", version };
  } catch (error) {
    if (error instanceof settings.SettingsError) {
      // "audit_failed" still saved a version: refresh so the page shows it.
      if (error.code === "audit_failed") refresh(installationId);
      return { status: "error", message: error.message };
    }
    console.error("saveSettings failed:", redact(error));
    return { status: "error", message: SOMETHING_WENT_WRONG };
  }
}
