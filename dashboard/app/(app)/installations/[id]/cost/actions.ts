"use server";

import { revalidatePath } from "next/cache";

import { CostInputsError, setCostInputs } from "@/lib/server/cost-inputs";
import { createServerSupabase } from "@/lib/supabase/server";

import type { CostInputsResult } from "./action-results";

const SESSION_ENDED = "Your session has ended. Sign in again.";
const SOMETHING_WENT_WRONG = "Something went wrong. Try again.";

/**
 * Saves how many Claude seats the client pays for, at what price, and what their provider charges
 * per million tokens for each model. Only an owner or admin of the installation's organization may.
 * `inputs` comes from the browser: setCostInputs checks it against the schema.
 */
export async function saveCostInputs(
  installationId: string,
  inputs: unknown,
): Promise<CostInputsResult> {
  try {
    // Verified with Supabase, not read from a cookie.
    const supabase = await createServerSupabase();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return { status: "error", message: SESSION_ENDED };
    await setCostInputs({ userId: user.id, installationId, inputs });
    revalidatePath(`/installations/${installationId}/cost`);
    return { status: "ok" };
  } catch (error) {
    if (error instanceof CostInputsError) return { status: "error", message: error.message };
    console.error("cost inputs action failed");
    return { status: "error", message: SOMETHING_WENT_WRONG };
  }
}
