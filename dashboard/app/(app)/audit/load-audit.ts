import "server-only";

import { z } from "zod";

import { AUDIT_ACTIONS, type AuditAction } from "@/lib/server/audit";
import { getAuthorEmails } from "@/lib/server/author-emails";
import { createServerSupabase } from "@/lib/supabase/server";

import { describeAudit, systemActor } from "./describe-audit";

export const AUDIT_PAGE_SIZE = 50;

const auditRow = z.object({
  id: z.number().int(),
  actor_user_id: z.uuid().nullable(),
  action: z.string(),
  details: z.unknown(),
  created_at: z.string(),
});

const LOAD_ERROR = "Could not load the audit log.";

export type AuditEntryView = {
  id: number;
  /**
   * Email of the person who did it, "The machine" for what its agent reported, or null when it is
   * unknown (no account, or no longer a member).
   */
  actor: string | null;
  description: string;
  createdAt: string;
};

export type AuditPage = {
  entries: AuditEntryView[];
  page: number;
  pageCount: number;
  total: number;
  /** The action type being filtered on, or null for all. */
  action: AuditAction | null;
};

/** Up to six digits: a typo in the address bar must not become a huge range query. */
function parsePage(value: string | undefined): number {
  return value !== undefined && /^[1-9]\d{0,5}$/.test(value) ? Number(value) : 1;
}

function parseAction(value: string | undefined): AuditAction | null {
  return AUDIT_ACTIONS.find((action) => action === value) ?? null;
}

/**
 * One page of an organization's audit log, newest first. `query` is the raw query string of the
 * page (user input): an unknown action type or a page that is not a positive whole number is
 * ignored rather than rejected.
 *
 * Reads as the logged-in user (anon key plus session), so row level security decides what is
 * visible; the explicit org filter only keeps the query to the organization being shown. Only the
 * actors' emails need more than that (getAuthorEmails, which skips non-members).
 *
 * A failed or unreadable query throws: an empty log would look like nothing ever happened.
 */
export async function loadAudit(
  orgId: string,
  query: { action?: string; page?: string },
): Promise<AuditPage> {
  const action = parseAction(query.action);
  const page = parsePage(query.page);
  const from = (page - 1) * AUDIT_PAGE_SIZE;

  const supabase = await createServerSupabase();
  let request = supabase
    .from("audit_log")
    .select("id, actor_user_id, action, details, created_at", { count: "exact" })
    .eq("org_id", orgId);
  if (action) request = request.eq("action", action);
  const stored = await request
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .range(from, from + AUDIT_PAGE_SIZE - 1);
  if (stored.error || stored.count === null) throw new Error(LOAD_ERROR);
  const rows = z.array(auditRow).safeParse(stored.data);
  if (!rows.success) throw new Error(LOAD_ERROR);

  const actors = await getAuthorEmails(
    orgId,
    rows.data.flatMap((row) => (row.actor_user_id === null ? [] : [row.actor_user_id])),
  );

  return {
    entries: rows.data.map((row) => ({
      id: row.id,
      actor:
        row.actor_user_id === null
          ? systemActor(row.action)
          : (actors.get(row.actor_user_id) ?? null),
      description: describeAudit(row.action, row.details),
      createdAt: row.created_at,
    })),
    page,
    pageCount: Math.max(1, Math.ceil(stored.count / AUDIT_PAGE_SIZE)),
    total: stored.count,
    action,
  };
}
