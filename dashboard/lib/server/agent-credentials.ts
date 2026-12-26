import "server-only";

import { type CredentialsResponse, credentialsResponseSchema } from "@/lib/contracts";

import { getLatestSettings } from "./agent-settings";
import { CredentialError, getGatewayProviderKey } from "./credentials";

const READ_ERROR = "Could not read the credentials.";

/**
 * The secrets an installation needs and its settings cannot carry (#186, ADR 11): today the key
 * for its model gateway's provider. Null when it needs none.
 *
 * The agent has no user session, so this reads with the service role: the installation id must be
 * the one from a verified agent key (verifyAgentKey), never one the request names.
 *
 * A key is only handed over when the installation's settings configure a gateway: a machine is
 * never given a secret it has nothing to do with. A key that is stored but cannot be opened throws
 * rather than answering "none": a gateway running without its key turns every request away, and
 * nobody would know why.
 */
export async function getAgentCredentials(
  installationId: string,
): Promise<CredentialsResponse | null> {
  const latest = await getLatestSettings(installationId);
  const settings = latest?.settings;
  if (!settings || !("gateway" in settings) || settings.gateway === undefined) return null;

  const providerKey = await getGatewayProviderKey(installationId).catch(() => {
    // Not the original error: it comes from code that has the key in its hands.
    throw new CredentialError(READ_ERROR);
  });
  if (providerKey === null) return null;

  const credentials = credentialsResponseSchema.safeParse({ gateway_provider_key: providerKey });
  // What is stored was checked when it was saved; checking it again here is what keeps anything
  // that could not have been saved by us from reaching a machine.
  if (!credentials.success) throw new CredentialError(READ_ERROR);
  return credentials.data;
}
