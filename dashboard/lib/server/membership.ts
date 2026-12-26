import "server-only";

import { redirect } from "next/navigation";
import { z } from "zod";

import { createServerSupabase } from "@/lib/supabase/server";

export const ONBOARDING_PATH = "/onboarding";

const membershipRow = z.object({
  role: z.enum(["owner", "admin"]),
  organizations: z.object({ id: z.uuid(), name: z.string() }),
});

export type Membership = {
  organizationId: string;
  organizationName: string;
  role: "owner" | "admin";
};

/**
 * The user's organization, or null when they have none yet. Row level security lets members read
 * every membership of their organization, so the lookup is limited to the user's own rows.
 * V1: one organization per user (the oldest membership if there were ever several).
 *
 * A failed lookup throws: reporting it as "no organization" would send an existing user to onboarding.
 */
export async function getMembership(userId: string): Promise<Membership | null> {
  const supabase = await createServerSupabase();
  const { data, error } = await supabase
    .from("memberships")
    .select("role, organizations(id, name)")
    .eq("user_id", userId)
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();

  if (error) throw new Error("Could not load your organization.");
  if (!data) return null;

  const row = membershipRow.safeParse(data);
  if (!row.success) throw new Error("Could not load your organization.");
  return {
    organizationId: row.data.organizations.id,
    organizationName: row.data.organizations.name,
    role: row.data.role,
  };
}

/** For pages behind login: the user's membership, or a redirect to onboarding. */
export async function requireMembership(userId: string): Promise<Membership> {
  const membership = await getMembership(userId);
  if (!membership) redirect(ONBOARDING_PATH);
  return membership;
}
