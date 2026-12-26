"use server";

import { redirect } from "next/navigation";

import { createServerSupabase } from "@/lib/supabase/server";

import { LOGIN_PATH } from "@/lib/supabase/route-access";

import { messages } from "../(auth)/form-state";
import { fieldErrorsFrom } from "../(auth)/schemas";
import { createOrganizationSchema } from "./schemas";
import type { OnboardingState } from "./state";

// Where a new organization lands (the page itself comes with the installations tickets).
const INSTALLATIONS_PATH = "/installations";

// Postgres error codes returned by create_organization().
const CHECK_VIOLATION = "23514"; // the name is not 2 to 60 characters
// No session: either a role without a user (28000), or, when the session has expired, the anon role,
// which may not call the function at all (42501).
const NO_SESSION_CODES = new Set(["28000", "42501"]);

export async function createOrganization(
  _previous: OnboardingState,
  formData: FormData,
): Promise<OnboardingState> {
  const typed = formData.get("name");
  const values = { name: typeof typed === "string" ? typed : "" };

  const parsed = createOrganizationSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) {
    return { status: "error", fieldErrors: fieldErrorsFrom(parsed.error), values };
  }

  let sessionEnded = false;
  try {
    const supabase = await createServerSupabase();
    // One database function creates the organization and its owner together. Calling it again for
    // the same user (a double submit) returns the same organization.
    const { error } = await supabase.rpc("create_organization", { org_name: parsed.data.name });
    if (error) {
      if (NO_SESSION_CODES.has(error.code)) sessionEnded = true;
      else if (error.code === CHECK_VIOLATION) {
        return {
          status: "error",
          fieldErrors: { name: ["Use 2 to 60 characters."] },
          values,
        };
      } else {
        return { status: "error", message: messages.unavailable, values };
      }
    }
  } catch {
    return { status: "error", message: messages.unavailable, values };
  }

  redirect(sessionEnded ? LOGIN_PATH : INSTALLATIONS_PATH);
}
