import "server-only";

import { z } from "zod";

import { type CostInputs, costInputsSchema, NO_COST_INPUTS } from "@/lib/cost-inputs";
import type { UsageRow } from "@/lib/cost";
import { installationModeSchema } from "@/lib/contracts";
import { ARCHIVED_MESSAGE } from "@/lib/installations/archived";
import { createServerSupabase } from "@/lib/supabase/server";

import { createAdminClient } from "./admin-client";
import { writeAudit } from "./audit";
import { canManageOrg } from "./manage-access";

// The cost page's data (#187). Reading is as the logged-in user, so row level security decides what is
// visible; writing the client's inputs is for an owner or admin, checked here like every other write.

const MESSAGES = {
  forbidden: "You are not allowed to do that.",
  archived: ARCHIVED_MESSAGE,
  not_workspaces: "Only an installation in workspace mode has a model gateway to cost.",
  failed: "Could not save. Try again.",
} as const;

/** A refusal the caller can show. */
export class CostInputsError extends Error {
  constructor(code: keyof typeof MESSAGES | "invalid", message?: string) {
    super(message ?? MESSAGES[code as keyof typeof MESSAGES]);
    this.name = "CostInputsError";
  }
}

const LOAD_ERROR = "Could not load the cost.";

const usageRow = z.object({
  pod_id: z.string(),
  model: z.string(),
  role: z.string().nullable(),
  requests: z.number().int().min(0),
  input_tokens: z.number().int().min(0),
  output_tokens: z.number().int().min(0),
});

const inputsRow = z.object({
  claude_seats: z.number().int(),
  claude_seat_price_usd: z.number(),
  model_prices: z.unknown(),
});

/** Rows per page of PostgREST's answer: its default cap is 1000, so ask for pages until one is short. */
const PAGE = 1000;

/**
 * The model gateway's usage of an installation from `from` to `to` (YYYY-MM-DD, both included), and
 * the client's inputs (none yet: zero seats and no prices). Throws when either cannot be read: a
 * cost shown from half the rows would be a wrong number that looks right.
 */
export async function loadCost(
  installationId: string,
  range: { from: string; to: string },
): Promise<{ rows: UsageRow[]; inputs: CostInputs }> {
  const supabase = await createServerSupabase();
  const rows: UsageRow[] = [];
  for (let from = 0; ; from += PAGE) {
    const page = await supabase
      .from("gateway_usage")
      .select("pod_id, model, role, requests, input_tokens, output_tokens")
      .eq("installation_id", installationId)
      .gte("day", range.from)
      .lte("day", range.to)
      .order("day")
      .order("pod_id")
      .order("model")
      .range(from, from + PAGE - 1);
    if (page.error) throw new Error(LOAD_ERROR);
    const parsed = z.array(usageRow).safeParse(page.data);
    if (!parsed.success) throw new Error(LOAD_ERROR);
    rows.push(...parsed.data);
    if (parsed.data.length < PAGE) break;
  }

  const stored = await supabase
    .from("installation_cost_inputs")
    .select("claude_seats, claude_seat_price_usd, model_prices")
    .eq("installation_id", installationId)
    .maybeSingle();
  if (stored.error) throw new Error(LOAD_ERROR);
  if (!stored.data) return { rows, inputs: NO_COST_INPUTS };
  const row = inputsRow.safeParse(stored.data);
  if (!row.success) throw new Error(LOAD_ERROR);
  const inputs = costInputsSchema.safeParse({
    claudeSeats: row.data.claude_seats,
    claudeSeatPriceUsd: row.data.claude_seat_price_usd,
    modelPrices: row.data.model_prices,
  });
  if (!inputs.success) throw new Error(LOAD_ERROR);
  return { rows, inputs: inputs.data };
}

const installationRow = z.object({
  org_id: z.uuid(),
  name: z.string(),
  mode: installationModeSchema.nullable().optional(),
  archived_at: z.string().nullable().optional(),
});

/** Saves the client's inputs. Only an owner or admin of the installation's organization may. */
export async function setCostInputs(input: {
  userId: string;
  installationId: string;
  inputs: unknown;
}): Promise<void> {
  const admin = createAdminClient();
  const lookup = await admin
    .from("installations")
    .select("org_id, name, mode, archived_at")
    .eq("id", input.installationId)
    .maybeSingle();
  if (lookup.error) throw new CostInputsError("failed");
  const installation = installationRow.safeParse(lookup.data);
  // Unknown and forbidden look the same, so ids cannot be probed.
  if (!installation.success) throw new CostInputsError("forbidden");
  if (!(await canManageOrg(admin, input.userId, installation.data.org_id))) {
    throw new CostInputsError("forbidden");
  }
  if (installation.data.archived_at) throw new CostInputsError("archived");
  if (installation.data.mode !== "workspaces") throw new CostInputsError("not_workspaces");

  const parsed = costInputsSchema.safeParse(input.inputs);
  if (!parsed.success) throw new CostInputsError("invalid", parsed.error.issues[0].message);

  const saved = await admin.from("installation_cost_inputs").upsert({
    installation_id: input.installationId,
    claude_seats: parsed.data.claudeSeats,
    claude_seat_price_usd: parsed.data.claudeSeatPriceUsd,
    model_prices: parsed.data.modelPrices,
    updated_at: new Date().toISOString(),
    updated_by: input.userId,
  });
  if (saved.error) throw new CostInputsError("failed");
  await writeAudit({
    orgId: installation.data.org_id,
    actorUserId: input.userId,
    action: "cost_inputs.saved",
    details: { installation_id: input.installationId, name: installation.data.name },
  });
}
