import "server-only";

import { createAdminClient } from "./admin-client";
import { getSecretKeys, openSecret, type SecretKeys } from "./secret-box";

// The client's secrets for one installation (#186, ADR 11). Today there is one kind: the key for
// the model gateway's provider. It is stored sealed (secret-box.ts) and never leaves the server
// except in the answer to the installation's own agent (Contract 2, `GET /api/agent/credentials`).
//
// Frozen (#287, ADR 16): nothing new is saved here. The provider key is now sealed in the browser to
// the machine key (sealed_secrets, provider-key.ts); what is still stored here is read for the agents
// from before that change, and removed with the sealed key. All of it goes in #290.
//
// Reads and writes use the service role, so every caller must have checked first that the user may
// act on this installation (lib/server/settings.ts does it the same way).

const TABLE = "installation_credentials";
const GATEWAY_PROVIDER_KEY = "gateway_provider_key";

const READ_ERROR = "Could not read the provider key.";
const CLEAR_ERROR = "Could not remove the provider key.";

export class CredentialError extends Error {}

/**
 * The installation's provider key, or null when it has none. Throws when the record cannot be read
 * or opened: answering "no key" would make a configured machine run without one.
 */
export async function getGatewayProviderKey(
  installationId: string,
  keys: SecretKeys = getSecretKeys(),
): Promise<string | null> {
  const { data, error } = await createAdminClient()
    .from(TABLE)
    .select("sealed")
    .eq("installation_id", installationId)
    .eq("kind", GATEWAY_PROVIDER_KEY)
    .maybeSingle();
  if (error) throw new CredentialError(READ_ERROR);
  if (!data) return null;
  const sealed = (data as { sealed?: unknown }).sealed;
  if (typeof sealed !== "string") throw new CredentialError(READ_ERROR);
  return openSecret(sealed, keys);
}

/** Whether the installation has a provider key, without opening it (nothing to show in a page). */
export async function hasGatewayProviderKey(installationId: string): Promise<boolean> {
  const { data, error } = await createAdminClient()
    .from(TABLE)
    .select("installation_id")
    .eq("installation_id", installationId)
    .eq("kind", GATEWAY_PROVIDER_KEY)
    .maybeSingle();
  if (error) throw new CredentialError(READ_ERROR);
  return data !== null;
}

/** Forget the installation's provider key. Its machine stops getting one on its next poll. */
export async function clearGatewayProviderKey(installationId: string): Promise<void> {
  const { error } = await createAdminClient()
    .from(TABLE)
    .delete()
    .eq("installation_id", installationId)
    .eq("kind", GATEWAY_PROVIDER_KEY);
  if (error) throw new CredentialError(CLEAR_ERROR);
}
