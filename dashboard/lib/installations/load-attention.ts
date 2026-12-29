import "server-only";

import { cache } from "react";
import { z } from "zod";

import { PROVIDER_KEY_KIND, PROVIDER_KEY_NAME, type WorkspaceSettings } from "@/lib/contracts";
import { readInstallScriptConfig } from "@/lib/install-script/build";
import { STORED_INSTALLATION_STATES } from "@/lib/installation-state";
import { type AttentionItem, attentionItems } from "@/lib/installations/attention";
import { storedBlockedHosts, storedDismissals } from "@/lib/installations/blocked-hosts";
import { storedMachineKeys } from "@/lib/installations/machine-key";
import { storedPods } from "@/lib/installations/pods";
import { reportedSecrets, storedProviderKey } from "@/lib/installations/provider-key";
import { storedRepos } from "@/lib/installations/repo-keys";
import { parseSelfcheck } from "@/lib/installations/summarize-selfcheck";
import { revokedInstallations } from "@/lib/server/revoked-installations";
import { isWorkspaceSettings, parseStoredSettings } from "@/lib/settings/stored";
import { createServerSupabase } from "@/lib/supabase/server";

const LOAD_ERROR = "Could not load what needs attention.";

/** The same limits as the pages that show them: far more than one installation has. */
const MACHINE_KEYS_READ = 100;
const DISMISSALS_READ = 2000;

const COLUMNS = [
  "id, state, last_seen_at, applied_version, pods, repos, secrets, secrets_reported_at",
  "blocked_hosts, release_version, target_release_version, target_release_at",
  "status_reports(error, selfcheck)",
  "settings_versions(version, settings)",
  "machine_keys(recipient, fingerprint, reported_at, last_reported_at, confirmed_at, confirmed_by, superseded_at, dismissed_at)",
  "sealed_secrets(version, fingerprint, destination, saved_at, removed_at)",
  "blocked_host_dismissals(role, host, dismissed_through)",
].join(", ");

// What does not read as expected counts as not reported, as on the pages that show it: one
// installation's unreadable value must not take the menu away from all the others.
const installationRow = z.object({
  id: z.uuid(),
  state: z.enum(STORED_INSTALLATION_STATES),
  last_seen_at: z.string().nullable(),
  applied_version: z.number().int().nullable(),
  pods: z.unknown().transform(storedPods),
  repos: z.unknown().transform(storedRepos),
  secrets: z.unknown(),
  secrets_reported_at: z.unknown(),
  blocked_hosts: z.unknown().transform(storedBlockedHosts),
  release_version: z.string().nullable().catch(null),
  target_release_version: z.string().nullable().catch(null),
  target_release_at: z.string().nullable().catch(null),
  status_reports: z.array(
    z.object({
      error: z.object({ code: z.string(), message: z.string().optional() }).nullable().catch(null),
      selfcheck: z.unknown().transform(parseSelfcheck),
    }),
  ),
  settings_versions: z.array(
    z.object({ version: z.number().int(), settings: z.unknown().transform(workspaceSettings) }),
  ),
  machine_keys: z.unknown().transform(storedMachineKeys),
  sealed_secrets: z.array(z.unknown()),
  blocked_host_dismissals: z.unknown().transform(storedDismissals),
});
type Row = z.infer<typeof installationRow>;

const appliedRow = z.object({
  installation_id: z.uuid(),
  settings: z.unknown().transform(workspaceSettings),
});

function workspaceSettings(value: unknown): WorkspaceSettings | null {
  const settings = parseStoredSettings(value);
  return settings && isWorkspaceSettings(settings) ? settings : null;
}

/**
 * What needs attention on every installation of the user's organization, by installation id: the one
 * source of the Overview's list, the menu's numbers and the installations list's (attentionItems).
 * Loaded once per request, whichever of them ask.
 *
 * Reads as the logged-in user, so row level security decides what is visible; only whether access was
 * revoked needs more than that (revokedInstallations). A failed query throws: an empty list would say
 * that nothing is wrong.
 */
export const loadAttention = cache(async (): Promise<Map<string, AttentionItem[]>> => {
  const supabase = await createServerSupabase();
  // Limits on a referenced table are per installation: the newest report and settings of each.
  const { data, error } = await supabase
    .from("installations")
    .select(COLUMNS)
    .order("reported_at", { referencedTable: "status_reports", ascending: false })
    .order("id", { referencedTable: "status_reports", ascending: false })
    .limit(1, { referencedTable: "status_reports" })
    .order("version", { referencedTable: "settings_versions", ascending: false })
    .limit(1, { referencedTable: "settings_versions" })
    .order("reported_at", { referencedTable: "machine_keys", ascending: false })
    .limit(MACHINE_KEYS_READ, { referencedTable: "machine_keys" })
    .eq("sealed_secrets.kind", PROVIDER_KEY_KIND)
    .eq("sealed_secrets.name", PROVIDER_KEY_NAME)
    .limit(DISMISSALS_READ, { referencedTable: "blocked_host_dismissals" });
  if (error) throw new Error(LOAD_ERROR);
  const parsed = z.array(installationRow).safeParse(data);
  if (!parsed.success) throw new Error(LOAD_ERROR);
  const rows = parsed.data;

  const [applied, revoked] = await Promise.all([
    olderAppliedSettings(supabase, rows),
    revokedInstallations(rows.map((row) => row.id)),
  ]);
  const offered = readInstallScriptConfig(process.env)?.version ?? null;
  const now = new Date();

  return new Map(
    rows.map((row) => {
      const latest = row.settings_versions[0];
      const facts = {
        id: row.id,
        revoked: revoked.has(row.id),
        state: row.state,
        lastSeenAt: row.last_seen_at,
        report: row.status_reports[0] ?? null,
        release: {
          running: row.release_version,
          offered,
          target: row.target_release_version,
          targetAt: row.target_release_at,
        },
        settings: latest?.settings ?? null,
        applied:
          (row.applied_version === latest?.version ? latest?.settings : applied.get(row.id)) ??
          null,
        pods: row.pods,
        repos: row.repos,
        machineKeys: row.machine_keys,
        providerKey: storedProviderKey(row.sealed_secrets[0]),
        reportedSecrets: reportedSecrets(row.secrets, row.secrets_reported_at),
        blockedHosts: row.blocked_hosts,
        dismissals: row.blocked_host_dismissals,
      };
      return [row.id, attentionItems(facts, now)];
    }),
  );
});

/**
 * The settings each machine applied, where they are not the newest: a host only reaches the pods once
 * the machine has applied settings that allow it. Asked for only where a host was refused.
 */
async function olderAppliedSettings(
  supabase: Awaited<ReturnType<typeof createServerSupabase>>,
  rows: readonly Row[],
): Promise<Map<string, WorkspaceSettings | null>> {
  const wanted = rows.filter(
    (row) =>
      row.blocked_hosts.length > 0 &&
      row.applied_version !== null &&
      row.applied_version !== row.settings_versions[0]?.version,
  );
  if (wanted.length === 0) return new Map();
  const { data, error } = await supabase
    .from("settings_versions")
    .select("installation_id, settings")
    .or(
      wanted
        .map((row) => `and(installation_id.eq.${row.id},version.eq.${row.applied_version})`)
        .join(","),
    );
  if (error) throw new Error(LOAD_ERROR);
  const parsed = z.array(appliedRow).safeParse(data);
  if (!parsed.success) throw new Error(LOAD_ERROR);
  return new Map(parsed.data.map((row) => [row.installation_id, row.settings]));
}
