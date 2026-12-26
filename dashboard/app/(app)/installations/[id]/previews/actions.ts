"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";

import { syncDeployments } from "@/lib/server/github-deployments";
import { PreviewActionError, rebuildPreview, stopPreview } from "@/lib/server/preview-actions";
import { redact } from "@/lib/server/redact";
import { createServerSupabase } from "@/lib/supabase/server";

import type { PreviewActionResult } from "./action-results";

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

async function run(
  action: (input: {
    userId: string;
    installationId: string;
    previewId: string;
  }) => Promise<unknown>,
  installationId: string,
  previewId: string,
): Promise<PreviewActionResult> {
  try {
    const userId = await currentUserId();
    if (!userId) return { status: "error", message: SESSION_ENDED };
    await action({ userId, installationId, previewId });
    revalidatePath(`/installations/${installationId}/previews`);
    // The pull request's deployment follows without waiting for the sweep, which retries a failure.
    after(() =>
      syncDeployments(installationId).catch(() =>
        console.error("GitHub deployments could not be synced after a preview action"),
      ),
    );
    return { status: "ok" };
  } catch (error) {
    if (error instanceof PreviewActionError) return { status: "error", message: error.message };
    console.error("preview action failed:", redact(error));
    return { status: "error", message: SOMETHING_WENT_WRONG };
  }
}

/** Rebuild (owner or admin): a new generation of the preview, recorded in the audit log. */
export async function rebuild(
  installationId: string,
  previewId: string,
): Promise<PreviewActionResult> {
  return run(rebuildPreview, installationId, previewId);
}

/** Stop (owner or admin): not wanted until the next push, recorded in the audit log. */
export async function stop(
  installationId: string,
  previewId: string,
): Promise<PreviewActionResult> {
  return run(stopPreview, installationId, previewId);
}
