import "server-only";

import { z } from "zod";

import {
  APPLICATION_SECRET_KIND,
  PROVIDER_KEY_KIND,
  PROVIDER_KEY_NAME,
  type WorkspaceSettings,
} from "@/lib/contracts";
import {
  type SecretLastUse,
  type StoredApplicationSecret,
  storedApplicationSecrets,
  storedSecretUses,
} from "@/lib/installations/application-secrets";
import {
  type MachineKeyState,
  machineKeyState,
  type StoredMachineKey,
  storedMachineKeys,
} from "@/lib/installations/machine-key";
import {
  destinationOf,
  providerKeyView,
  type ProviderKeyView,
  type ReportedSecrets,
  reportedSecrets,
  type StoredProviderKey,
  storedProviderKey,
} from "@/lib/installations/provider-key";
import { type ReportedRepo, storedRepos } from "@/lib/installations/repo-keys";
import { getAuthorEmails } from "@/lib/server/author-emails";
import { hasLegacyProviderKey } from "@/lib/server/provider-key";
import { createServerSupabase } from "@/lib/supabase/server";

// What the Keys & access page reads besides the settings: the repositories' deploy keys as the agent
// last reported them, every machine key it reported with what was decided about each, the provider key
// and the application secrets' values as stored (never their ciphertext) and what the machine reported
// doing with them, each application secret's last use by pod (#302), and when the machine last
// reported. Only public halves and ciphertext are ever stored. Read as the logged-in user, so row level
// security decides what is visible; only the confirmer's email needs more than that
// (getAuthorEmails). A failed query throws.

const LOAD_ERROR = "Could not load the keys.";

/** Far more keys than one machine reports (the database keeps at most 20 waiting at once). */
const MACHINE_KEYS_READ = 100;

export type KeysPageData = {
  /** The repositories the machine reported, or null when not reported yet (or unreadable). */
  repos: ReportedRepo[] | null;
  /** When the machine last reported anything, or null when it never did. */
  lastSeenAt: string | null;
  /** The machine keys it reported, newest first; empty when it reported none. */
  machineKeys: StoredMachineKey[];
  /** The email of whoever confirmed the confirmed key, or null when none is or it is not known. */
  machineKeyConfirmedBy: string | null;
  /** The model gateway's provider key as stored, or null when none was ever saved. */
  providerKey: StoredProviderKey | null;
  /** What the machine last reported doing with its sealed secrets, or null when it never did. */
  reportedSecrets: ReportedSecrets | null;
  /** The application secrets' sealed values as stored, removed ones included (#301). */
  applicationSecrets: StoredApplicationSecret[];
  /** When each pod last had each application secret sent, as kept from every report (#302). */
  secretUses: SecretLastUse[];
};

export async function loadKeysPage(installationId: string): Promise<KeysPageData> {
  const supabase = await createServerSupabase();
  const [installation, machineKeyRows, providerKeyRow, applicationSecretRows, secretUseRows] =
    await Promise.all([
      supabase
        .from("installations")
        .select("org_id, repos, last_seen_at, secrets, secrets_reported_at")
        .eq("id", installationId)
        .maybeSingle(),
      supabase
        .from("machine_keys")
        .select(
          "recipient, fingerprint, reported_at, last_reported_at, confirmed_at, confirmed_by, superseded_at, dismissed_at",
        )
        .eq("installation_id", installationId)
        .order("reported_at", { ascending: false })
        .limit(MACHINE_KEYS_READ),
      supabase
        .from("sealed_secrets")
        .select("version, fingerprint, destination, saved_at, removed_at")
        .eq("installation_id", installationId)
        .eq("kind", PROVIDER_KEY_KIND)
        .eq("name", PROVIDER_KEY_NAME)
        .maybeSingle(),
      supabase
        .from("sealed_secrets")
        .select("name, version, fingerprint, bound_hosts, saved_at, removed_at")
        .eq("installation_id", installationId)
        .eq("kind", APPLICATION_SECRET_KIND),
      supabase
        .from("application_secret_use")
        .select("name, pod_id, last_used")
        .eq("installation_id", installationId),
    ]);
  if (
    installation.error ||
    machineKeyRows.error ||
    providerKeyRow.error ||
    applicationSecretRows.error ||
    secretUseRows.error
  ) {
    throw new Error(LOAD_ERROR);
  }

  const machineKeys = storedMachineKeys(machineKeyRows.data);
  const confirmedBy =
    machineKeys.find((key) => key.state === "confirmed")?.confirmation?.byUserId ?? null;
  const orgId = z.uuid().safeParse(installation.data?.org_id);
  const emails =
    confirmedBy && orgId.success ? await getAuthorEmails(orgId.data, [confirmedBy]) : null;

  const lastSeenAt = installation.data?.last_seen_at;
  return {
    repos: storedRepos(installation.data?.repos),
    lastSeenAt: typeof lastSeenAt === "string" ? lastSeenAt : null,
    machineKeys,
    machineKeyConfirmedBy: (confirmedBy && emails?.get(confirmedBy)) ?? null,
    providerKey: storedProviderKey(providerKeyRow.data),
    reportedSecrets: reportedSecrets(
      installation.data?.secrets,
      installation.data?.secrets_reported_at,
    ),
    applicationSecrets: storedApplicationSecrets(applicationSecretRows.data),
    secretUses: storedSecretUses(secretUseRows.data),
  };
}

/**
 * The provider key as the Keys & access and Model gateway pages show it, with what it is worked out
 * from: the page's keys, and the machine keys' state. Whether a key saved before keys were sealed is
 * still stored is asked only for someone who may manage the installation (`canManage`); `removable`
 * says whether Remove would take a key off.
 */
export async function loadProviderKey(input: {
  installationId: string;
  userId: string;
  settings: WorkspaceSettings | null;
  canManage: boolean;
}): Promise<{
  keys: KeysPageData;
  machineKey: MachineKeyState;
  view: ProviderKeyView;
  removable: boolean;
}> {
  const { installationId, userId, settings, canManage } = input;
  const [keys, legacy] = await Promise.all([
    loadKeysPage(installationId),
    canManage ? hasLegacyProviderKey({ userId, installationId }) : false,
  ]);
  const machineKey = machineKeyState(keys.machineKeys, keys.lastSeenAt, keys.machineKeyConfirmedBy);
  const view = providerKeyView({
    gatewayHost: settings?.gateway ? destinationOf(settings.gateway.baseUrl) : null,
    stored: keys.providerKey,
    legacy,
    machineKey,
    reported: keys.reportedSecrets,
  });
  const removable = (keys.providerKey !== null && keys.providerKey.removedAt === null) || legacy;
  return { keys, machineKey, view, removable };
}
