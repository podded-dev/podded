import "server-only";

import type { BlockedHost, WorkspaceSettings } from "@/lib/contracts";
import {
  type BlockedHostDismissal,
  storedBlockedHosts,
  storedDismissals,
} from "@/lib/installations/blocked-hosts";
import { isWorkspaceSettings, parseStoredSettings } from "@/lib/settings/stored";
import { createServerSupabase } from "@/lib/supabase/server";

// What the Roles page reads besides the settings (#315): the hosts the egress proxy refused each pod, as
// the agent last reported them (null before it ever did), the ones dismissed per role, and the settings
// the machine applied (null while none), since a host only reaches its pods once they allow it. Read as the
// logged-in user, so row level security decides what is visible. A failed query throws.

const LOAD_ERROR = "Could not load the blocked hosts.";

/** Far more than one installation's roles and hosts: the agent reports at most 300 hosts. */
const DISMISSALS_READ = 2000;

export async function loadBlockedHosts(installationId: string): Promise<{
  blockedHosts: BlockedHost[] | null;
  dismissals: BlockedHostDismissal[];
  applied: WorkspaceSettings | null;
}> {
  const supabase = await createServerSupabase();
  const [installation, dismissals] = await Promise.all([
    supabase
      .from("installations")
      .select("blocked_hosts, applied_version")
      .eq("id", installationId)
      .maybeSingle(),
    supabase
      .from("blocked_host_dismissals")
      .select("role, host, dismissed_through")
      .eq("installation_id", installationId)
      .limit(DISMISSALS_READ),
  ]);
  if (installation.error || dismissals.error) throw new Error(LOAD_ERROR);
  const reported: unknown = installation.data?.blocked_hosts ?? null;
  return {
    blockedHosts: reported === null ? null : storedBlockedHosts(reported),
    dismissals: storedDismissals(dismissals.data),
    applied: await appliedSettings(supabase, installationId, installation.data?.applied_version),
  };
}

/** The workspace settings of the version the machine applied, or null while it applied none. */
async function appliedSettings(
  supabase: Awaited<ReturnType<typeof createServerSupabase>>,
  installationId: string,
  version: unknown,
): Promise<WorkspaceSettings | null> {
  if (typeof version !== "number") return null;
  const { data, error } = await supabase
    .from("settings_versions")
    .select("settings")
    .eq("installation_id", installationId)
    .eq("version", version)
    .maybeSingle();
  if (error) throw new Error(LOAD_ERROR);
  const settings = parseStoredSettings(data?.settings);
  return settings && isWorkspaceSettings(settings) ? settings : null;
}
