import "server-only";

import { z } from "zod";

import { settingsResponseSchema } from "@/lib/contracts";

import { createAdminClient } from "./admin-client";

type SavedSettings = z.infer<typeof settingsResponseSchema>;

const READ_ERROR = "Could not read the settings.";

/**
 * The newest settings version saved for an installation, or null when none was saved yet.
 *
 * The agent has no user session, so this reads with the service role: the installation id must be
 * the one from a verified agent key (verifyAgentKey), never one the request names.
 *
 * What is read is checked against the contract before it is returned, so a row that does not match
 * is never sent to a machine. That throws: it is our data that is wrong, not the agent's request.
 *
 * Secrets are never part of this: the client's provider key for a model gateway (#186, ADR 11) is
 * sealed in the browser to the machine key, in its own table, and has its own answer,
 * GET /api/agent/secrets (ADR 16).
 */
export async function getLatestSettings(installationId: string): Promise<SavedSettings | null> {
  const { data, error } = await createAdminClient()
    .from("settings_versions")
    .select("version, settings")
    .eq("installation_id", installationId)
    .order("version", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(READ_ERROR);
  if (!data) return null;

  const row = settingsResponseSchema.safeParse(data);
  if (!row.success) throw new Error(READ_ERROR);
  return row.data;
}
