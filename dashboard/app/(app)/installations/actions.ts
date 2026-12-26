"use server";

import { revalidatePath } from "next/cache";

import * as enrollment from "@/lib/server/enrollment";
import { redact } from "@/lib/server/redact";
import { ReleaseTargetError, setTargetRelease } from "@/lib/server/release-target";
import { createServerSupabase } from "@/lib/supabase/server";

import type {
  CreateInstallationResult,
  RequestUpdateResult,
  RevokeInstallationResult,
} from "./action-results";

const INSTALLATIONS_PATH = "/installations";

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

/** Messages for refusals we chose to explain; everything else is "something went wrong". */
function messageFor(error: unknown, action: string): string {
  if (error instanceof enrollment.EnrollmentError) return error.message;
  if (error instanceof ReleaseTargetError) return error.message;
  console.error(`${action} failed:`, redact(error));
  return SOMETHING_WENT_WRONG;
}

/**
 * Adds an installation to the organization and returns the one-time enrollment token. Only an
 * owner or admin of that organization may; the check happens in code, then the write uses the
 * service role.
 */
export async function createInstallation(
  orgId: string,
  name: string,
): Promise<CreateInstallationResult> {
  try {
    const userId = await currentUserId();
    if (!userId) return { status: "error", message: SESSION_ENDED };

    const result = await enrollment.createInstallation({ userId, orgId, name });
    revalidatePath(INSTALLATIONS_PATH);
    return { status: "ok", ...result };
  } catch (error) {
    return { status: "error", message: messageFor(error, "createInstallation") };
  }
}

/** Revokes an installation's agent keys. Only an owner or admin of its organization may. */
export async function revokeInstallation(
  installationId: string,
): Promise<RevokeInstallationResult> {
  try {
    const userId = await currentUserId();
    if (!userId) return { status: "error", message: SESSION_ENDED };

    await enrollment.revokeInstallation({ userId, installationId });
    revalidatePath(INSTALLATIONS_PATH);
    return { status: "ok" };
  } catch (error) {
    return { status: "error", message: messageFor(error, "revokeInstallation") };
  }
}

/**
 * Asks an installation's machine to update to the release this dashboard offers. Only an owner or
 * admin of its organization may. Nothing is applied here: the machine's agent reads the choice on
 * its next poll and installs it itself (ADR 9).
 */
export async function requestUpdate(installationId: string): Promise<RequestUpdateResult> {
  try {
    const userId = await currentUserId();
    if (!userId) return { status: "error", message: SESSION_ENDED };

    const { version } = await setTargetRelease({ userId, installationId });
    revalidatePath(`${INSTALLATIONS_PATH}/${installationId}`);
    return { status: "ok", version };
  } catch (error) {
    return { status: "error", message: messageFor(error, "requestUpdate") };
  }
}
