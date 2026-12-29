import "server-only";

import { z } from "zod";

import { PREVIEW_ID_PATTERN } from "@/lib/contracts";
import { ARCHIVED_MESSAGE } from "@/lib/installations/archived";

import { createAdminClient } from "./admin-client";
import { writeAudit } from "./audit";
import { canManageOrg } from "./manage-access";

// What an owner or admin may do to one preview from the Previews page (docs/specs/previews.md §8.3):
// Rebuild (a new generation of the same commit) and Stop (not wanted until the next push). Both are
// written to the audit log. The agent picks the change up on its next poll; the caller brings the
// GitHub deployment up to date.

const MESSAGES = {
  forbidden: "You are not allowed to do that.",
  archived: ARCHIVED_MESSAGE,
  not_found: "That preview no longer exists, or its pull request is closed.",
  failed: "Something went wrong. Try again.",
} as const;

/** A refusal the caller can show: its message is safe to display. */
export class PreviewActionError extends Error {
  constructor(readonly code: keyof typeof MESSAGES) {
    super(MESSAGES[code]);
    this.name = "PreviewActionError";
  }
}

const input = z.object({
  userId: z.uuid(),
  installationId: z.uuid(),
  previewId: z.string().regex(PREVIEW_ID_PATTERN),
});
const installationRow = z.object({
  org_id: z.uuid(),
  name: z.string(),
  archived_at: z.string().nullable().optional(),
});
const previewRow = z.object({ repo_url: z.string(), pr_number: z.number().int() });

type Input = z.infer<typeof input>;

/**
 * The installation and the open preview, once the user is known to manage the installation. An
 * unknown installation is refused like a forbidden one, so ids cannot be probed.
 */
async function authorize(raw: Input) {
  const parsed = input.safeParse(raw);
  if (!parsed.success) throw new PreviewActionError("not_found");
  const { userId, installationId, previewId } = parsed.data;
  const admin = createAdminClient();

  const installation = await admin
    .from("installations")
    .select("org_id, name, archived_at")
    .eq("id", installationId)
    .maybeSingle();
  if (installation.error) throw new PreviewActionError("failed");
  const found = installationRow.safeParse(installation.data);
  if (!found.success) throw new PreviewActionError("forbidden");
  if (!(await canManageOrg(admin, userId, found.data.org_id))) {
    throw new PreviewActionError("forbidden");
  }
  if (found.data.archived_at) throw new PreviewActionError("archived");

  const preview = await admin
    .from("previews")
    .select("repo_url, pr_number")
    .eq("id", previewId)
    .eq("installation_id", installationId)
    .eq("pr_state", "open")
    .maybeSingle();
  if (preview.error) throw new PreviewActionError("failed");
  const open = previewRow.safeParse(preview.data);
  if (!open.success) throw new PreviewActionError("not_found");

  return { admin, orgId: found.data.org_id, name: found.data.name, ...open.data };
}

async function audit(
  action: "preview.rebuilt" | "preview.stopped",
  raw: Input,
  found: Awaited<ReturnType<typeof authorize>>,
  extra: Record<string, unknown> = {},
) {
  await writeAudit({
    orgId: found.orgId,
    actorUserId: raw.userId,
    action,
    details: {
      installation_id: raw.installationId,
      name: found.name,
      preview_id: raw.previewId,
      repo_url: found.repo_url,
      pr_number: found.pr_number,
      ...extra,
    },
  });
}

/** Rebuild: a new generation, so the agent replaces the preview's pod. Ends a stop by a user. */
export async function rebuildPreview(raw: Input): Promise<{ generation: number }> {
  const found = await authorize(raw);
  const { data, error } = await found.admin.rpc("rebuild_preview", {
    p_installation_id: raw.installationId,
    p_id: raw.previewId,
  });
  if (error) throw new PreviewActionError("failed");
  if (typeof data !== "number") throw new PreviewActionError("not_found");
  await audit("preview.rebuilt", raw, found, { generation: data });
  return { generation: data };
}

/** Stop: not wanted until the pull request's next push (or a Rebuild). */
export async function stopPreview(raw: Input): Promise<void> {
  const found = await authorize(raw);
  // Open again here: the pull request may have closed since authorize() read it.
  const { data, error } = await found.admin
    .from("previews")
    .update({ stopped_by_user: true })
    .eq("id", raw.previewId)
    .eq("installation_id", raw.installationId)
    .eq("pr_state", "open")
    .select("id");
  if (error) throw new PreviewActionError("failed");
  if (!data || data.length === 0) throw new PreviewActionError("not_found");
  await audit("preview.stopped", raw, found);
}
