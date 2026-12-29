import "server-only";

import { isLocalChatAddress, isLocalHost } from "@/lib/chat-address";
import type { StatusRequest } from "@/lib/contracts";

import { createAdminClient } from "./admin-client";
import { redact } from "./redact";

/** How many reports are kept per installation: the newest ones, older ones are deleted. */
export const STATUS_REPORTS_KEPT = 500;

/**
 * Stores an agent's status report and updates what its installation shows (state, applied version,
 * versions, last seen), in one database transaction that also deletes all but the newest
 * STATUS_REPORTS_KEPT reports.
 *
 * Returns "unknown_version" when the report names a settings version this installation does not
 * have (nothing is stored then). The installation id must come from a verified agent key.
 *
 * The error message and the check names are free text from a machine, so they go through redact()
 * before they are stored: a token or key that ended up in one is removed. That is best effort: it
 * recognises the shapes of our secrets (and of any 64-character hex string, so an image digest in a
 * message is replaced too), not client content. What keeps client content out is the contract:
 * strict objects, 200 characters of free text, 50 checks.
 *
 * Throws when the database cannot be reached: that is our failure, not a bad report.
 */
export async function recordAgentStatus(
  installationId: string,
  report: StatusRequest,
): Promise<"recorded" | "unknown_version"> {
  const { data, error } = await createAdminClient().rpc("record_agent_status", {
    p_installation_id: installationId,
    p_applied_version: report.applied_version,
    p_state: report.state,
    p_error: report.error === null ? null : redact(report.error),
    p_agent_version: report.agent_version,
    p_chart_version: report.chart_version,
    p_selfcheck: redact(report.selfcheck),
    p_keep: STATUS_REPORTS_KEPT,
    // Numbers only (validated by the contract): nothing to redact.
    p_hardware: report.hardware ?? null,
    // Only an address of a local network is stored (see isLocalChatAddress): a report with another
    // one is accepted and keeps the stored address. Null leaves the stored address as it is.
    p_chat_url: report.chat_url && isLocalChatAddress(report.chat_url) ? report.chat_url : null,
    // Null leaves the stored mode as it is.
    p_mode: report.mode ?? null,
    // The release the machine runs, so the dashboard can say whether it is behind the one it
    // offers (ADR 9). Null leaves the stored value as it is: an older agent does not send one.
    p_release_version: report.release_version ?? null,
    // The latest pods, replacing the stored ones; null leaves them as they are. The reason is a fixed
    // sentence from the agent, redacted like any free text. How to reach a pod is kept only for a
    // host of a local network, as for the chat address. That it reached its spend limit (#189) is a
    // yes. Its agent actions (#316) are a count, a time
    // and a tool's name, its MCP calls (#349) counts, a time and a server's and a tool's name (the
    // contract allows nothing else): nothing to redact.
    p_pods:
      report.pods?.map((pod) => ({
        id: pod.id,
        state: pod.state,
        reason: pod.reason === null ? null : redact(pod.reason),
        ssh: pod.ssh && isLocalHost(pod.ssh.host) ? pod.ssh : null,
        ...(pod.budget_reached ? { budget_reached: true } : {}),
        ...(pod.actions ? { actions: pod.actions } : {}),
        ...(pod.mcp ? { mcp: pod.mcp } : {}),
      })) ?? null,
    // Counts, pod ids, roles, days and model names: the contract allows nothing else, so there is
    // nothing to redact. Each entry replaces the stored row for its day, pod and model.
    p_usage: report.usage ?? null,
    // How each preview the agent knows is: ids, numbers and words from a fixed list (the contract
    // allows nothing else), so nothing to redact. Previews it no longer lists lose their state;
    // null leaves them as they are.
    p_previews: report.previews ?? null,
    // The repositories and the host's answer to each deploy key, replacing the stored list; null
    // leaves it as it is. URLs, booleans, words from a fixed list and public keys only.
    p_repos: report.repos ?? null,
    // The public half of the machine's own key (ADR 16), whose fingerprint the route checked: kept
    // as the reported key, never as a confirmed one. Null leaves the stored key as it is.
    p_machine_key: report.machine_key ?? null,
    // What the agent did with each sealed secret (#287): kinds, names, versions and words from a
    // fixed list, never a value, and what the provider answered the key's test (#288): an HTTP
    // status and an error code the contract holds to an identifier, which the agent never sends
    // when it holds the key. Nothing to redact. Replaces the stored list; null leaves it.
    p_secrets: report.secrets ?? null,
    // The hosts the egress proxy refused each pod over the last 7 days (#315): pod ids, host names,
    // counts and times, which is all the contract allows, so nothing to redact. Replaces the stored
    // list; null leaves it.
    p_blocked: report.blocked ?? null,
  });
  if (error || typeof data !== "boolean") throw new Error("Could not record the status.");
  return data ? "recorded" : "unknown_version";
}
