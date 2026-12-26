import "server-only";

import { type SecretsResponse, secretsResponseSchema } from "@/lib/contracts";

import { createAdminClient } from "./admin-client";

const READ_ERROR = "Could not read the secrets.";

/**
 * The sealed secrets of an installation (Contract 2, GET /api/agent/secrets, #287): each one's kind,
 * name, the fingerprint of the machine key it was sealed to, and the ciphertext. A removed secret is
 * left out, so its machine takes it off. The dashboard cannot open any of it. Whole or not at all: a
 * list the database cut short throws, since the agent takes off whatever a valid answer leaves out.
 *
 * The agent has no user session, so this reads with the service role: the installation id must be the
 * one from a verified agent key (verifyAgentKey), never one the request names. The answer is checked
 * against the contract first: a stored row that breaks it throws rather than being sent, since the
 * agent would refuse the whole answer.
 */
export async function getAgentSecrets(installationId: string): Promise<SecretsResponse> {
  // Only the secrets that still have a value: a removed one keeps its row for its version, and those
  // pile up (one per deleted pod and MCP server). Counted, because the database returns a bounded
  // number of rows: a list cut short would read as "these secrets were removed".
  const { data, error, count } = await createAdminClient()
    .from("sealed_secrets")
    .select("kind, name, fingerprint, ciphertext", { count: "exact" })
    .eq("installation_id", installationId)
    .not("ciphertext", "is", null)
    .order("kind")
    .order("name");
  if (error || !Array.isArray(data)) throw new Error(READ_ERROR);
  if (typeof count === "number" && count > data.length) throw new Error(READ_ERROR);

  const answer = secretsResponseSchema.safeParse({
    installation_id: installationId,
    secrets: data.filter((row: { ciphertext?: unknown }) => row.ciphertext !== null),
  });
  if (!answer.success) throw new Error(READ_ERROR);
  return answer.data;
}
