import "server-only";

import { z } from "zod";

import {
  type ConnectOpenResponse,
  CONNECT_REFUSALS,
  connectSaveRequestSchema,
  type ConnectSealedToken,
  MCP_CONNECT_TOKEN_PATTERN,
  MCP_CONNECT_TOKEN_PREFIX,
  MCP_SERVER_NAME_PATTERN,
  MCP_TOKEN_KIND,
  mcpTokenName,
  POD_ID_PATTERN,
} from "@/lib/contracts";
import { ARCHIVED_MESSAGE } from "@/lib/installations/archived";
import { machineKeyState, storedMachineKeys } from "@/lib/installations/machine-key";
import { podMcpServers, storedMcpTokens } from "@/lib/installations/mcp-connections";
import { isWorkspaceSettings } from "@/lib/settings/stored";

import { createAdminClient } from "./admin-client";
import { getLatestSettings } from "./agent-settings";
import { writeAudit } from "./audit";
import { managedInstallation } from "./installation-access";
import { generateToken, hashToken } from "./tokens";

// Connect links (#347, ADR 20): how a pod's developer, who has no account, gives their own token for
// each MCP server of the pod's role. An owner or admin makes a link for the pod; whoever holds it may,
// once and within 24 hours, store tokens their browser sealed to the machine key, for that pod only.
// A token never reaches this code: what arrives is ciphertext only the machine can open.

/** As long as an enrollment token: a day to pass the link on and for the developer to open it. */
export const MCP_CONNECT_LINK_TTL_SECONDS = 24 * 60 * 60;

const MESSAGES = {
  forbidden: "You are not allowed to do that.",
  archived: ARCHIVED_MESSAGE,
  not_workspaces: "Only an installation in workspace mode has pods.",
  no_pod: "This pod is no longer in the settings. Reload the page.",
  no_servers:
    "This pod's role names no MCP server: choose the role's MCP servers on the Roles page first.",
  invalid: "The sealed key is not one this page could have made. Reload the page and try again.",
  link_invalid: "This link was already used or has expired. Ask your administrator for a new one.",
  not_in_role: "The pod's MCP servers changed since this page was opened. Reload the page.",
  changed: "A key was saved meanwhile. Reload the page and paste your key again.",
  key_changed:
    "The machine's key changed since this page was opened. Reload the page and paste your key again.",
  key_pending:
    "The machine's key waits for your administrator's decision. Ask them to confirm it, then reload this page.",
  audit_failed: "The link was not made: it could not be recorded in the audit log.",
  removed_audit_failed: "The token was removed, but it could not be recorded in the audit log.",
} as const;

export type McpConnectErrorCode = keyof typeof MESSAGES;

/** A refusal the caller can show: its message is safe to display and never carries a token. */
export class McpConnectError extends Error {
  constructor(readonly code: McpConnectErrorCode) {
    super(MESSAGES[code]);
    this.name = "McpConnectError";
  }
}

type Admin = ReturnType<typeof createAdminClient>;

const openedRow = z.object({
  installation_id: z.uuid(),
  pod_id: z.string(),
  expires_at: z.string(),
});
const installationRow = z.object({ name: z.string() });

const LINK_ERROR = "Could not make the connect link.";
const OPEN_ERROR = "Could not read the connect link.";
const SAVE_ERROR = "Could not save the tokens.";
const REMOVE_ERROR = "Could not remove the token.";

/** The installation to write to, once the user is known to manage it. Unknown and forbidden look the same. */
async function authorize(admin: Admin, userId: string, installationId: string) {
  if (!z.uuid().safeParse(userId).success || !z.uuid().safeParse(installationId).success) {
    throw new McpConnectError("forbidden");
  }
  const installation = await managedInstallation(admin, userId, installationId);
  if (!installation) throw new McpConnectError("forbidden");
  if (installation.archived) throw new McpConnectError("archived");
  return installation;
}

/** The newest workspace settings of an installation, or null when it has none. */
async function workspaceSettings(installationId: string) {
  const settings = (await getLatestSettings(installationId))?.settings;
  return settings && isWorkspaceSettings(settings) ? settings : null;
}

/**
 * Makes a connect link for a pod: valid 24 hours, single use, and the only one that works for that
 * pod (an earlier unused one is ended). Returns the link's token, which exists nowhere else and is
 * never shown again; only its SHA-256 is stored. The caller must be an owner or admin of the
 * installation's organization, and the pod's role must name an MCP server of the catalog.
 *
 * Throws McpConnectError, also "audit_failed": the link was made but never returned, so it cannot be
 * used, and the next one made for the pod ends it.
 */
export async function createConnectLink(input: {
  userId: string;
  installationId: string;
  podId: string;
}): Promise<{ token: string; expiresAt: string }> {
  const admin = createAdminClient();
  const installation = await authorize(admin, input.userId, input.installationId);
  if (installation.mode !== "workspaces") throw new McpConnectError("not_workspaces");
  const settings = await workspaceSettings(input.installationId);
  if (!settings?.pods.some((pod) => pod.id === input.podId)) throw new McpConnectError("no_pod");
  if (podMcpServers(settings, input.podId).length === 0) throw new McpConnectError("no_servers");

  const { plain, hash } = generateToken(MCP_CONNECT_TOKEN_PREFIX);
  const { data, error } = await admin.rpc("create_mcp_connect_link", {
    p_installation_id: input.installationId,
    p_pod_id: input.podId,
    p_token_hash: hash,
    p_ttl_seconds: MCP_CONNECT_LINK_TTL_SECONDS,
    p_user_id: input.userId,
  });
  if (error || typeof data !== "string") throw new Error(LINK_ERROR);

  await writeAudit({
    orgId: installation.orgId,
    actorUserId: input.userId,
    action: "mcp_link.created",
    details: {
      installation_id: input.installationId,
      name: installation.name,
      pod_id: input.podId,
    },
  }).catch(() => {
    throw new McpConnectError("audit_failed");
  });
  return { token: plain, expiresAt: data };
}

/** The installation and pod a link is for while it works, or null. Does not spend it. */
async function linkTarget(admin: Admin, token: string) {
  if (!MCP_CONNECT_TOKEN_PATTERN.test(token)) return null;
  const { data, error } = await admin.rpc("open_mcp_connect_link", {
    p_token_hash: hashToken(token),
  });
  if (error || !Array.isArray(data)) throw new Error(OPEN_ERROR);
  if (data.length === 0) return null;
  const row = openedRow.safeParse(data[0]);
  if (!row.success || !POD_ID_PATTERN.test(row.data.pod_id)) throw new Error(OPEN_ERROR);
  return {
    installationId: row.data.installation_id,
    podId: row.data.pod_id,
    expiresAt: row.data.expires_at,
  };
}

/**
 * What a connect link is for, for the page it opens: the pod, the MCP servers of its role with the
 * key each asks for, the version to seal for each, and the confirmed machine key to seal to. Null for
 * a link that is unknown, used or expired (the caller cannot tell which), and once its pod is gone or
 * its role names no server. The holder of the link has no account: this reads with the service role,
 * and gives only what the page shows.
 *
 * Throws when the database cannot be read: our failure, not a bad link.
 */
export async function openConnectLink(token: string): Promise<ConnectOpenResponse | null> {
  const admin = createAdminClient();
  const link = await linkTarget(admin, token);
  if (!link) return null;
  const settings = await workspaceSettings(link.installationId);
  const servers = settings ? podMcpServers(settings, link.podId) : [];
  if (servers.length === 0) return null;

  const [installation, machineKeys, tokens] = await Promise.all([
    admin.from("installations").select("name").eq("id", link.installationId).maybeSingle(),
    admin
      .from("machine_keys")
      .select(
        "recipient, fingerprint, reported_at, last_reported_at, confirmed_at, confirmed_by, superseded_at, dismissed_at",
      )
      .eq("installation_id", link.installationId)
      .order("reported_at", { ascending: false })
      .limit(100),
    admin
      .from("sealed_secrets")
      .select("name, version, saved_at, removed_at")
      .eq("installation_id", link.installationId)
      .eq("kind", MCP_TOKEN_KIND)
      // This pod's only: an installation keeps a row per pod and server it ever had a token for.
      .in(
        "name",
        servers.map((server) => mcpTokenName(server.name, link.podId)),
      ),
  ]);
  const name = installationRow.safeParse(installation.data);
  if (installation.error || machineKeys.error || tokens.error || !name.success) {
    throw new Error(OPEN_ERROR);
  }

  // Sealed only to the key an administrator confirmed, and to none while another waits (ADR 16 §4).
  const keys = machineKeyState(storedMachineKeys(machineKeys.data), null, null);
  const sealTo =
    keys.status === "reported" && keys.pending.length === 0 && keys.confirmed
      ? { recipient: keys.confirmed.recipient, fingerprint: keys.confirmed.fingerprint }
      : null;
  const stored = storedMcpTokens(tokens.data);
  return {
    installation_id: link.installationId,
    installation_name: name.data.name,
    pod_id: link.podId,
    expires_at: link.expiresAt,
    machine_key: sealTo,
    servers: servers.map((server) => {
      const held = stored.find(
        (candidate) => candidate.server === server.name && candidate.podId === link.podId,
      );
      return {
        name: server.name,
        title: server.title,
        host: server.host,
        token: server.token,
        version: (held?.version ?? 0) + 1,
        connected: held !== undefined && held.removedAt === null,
      };
    }),
  };
}

/**
 * Stores the tokens a developer's browser sealed through a connect link, each for the link's pod and
 * its server's host, and spends the link: together or not at all. Refused, with a McpConnectError,
 * for a link that no longer works, a server that is not one of the pod's role, a token not sealed to
 * the confirmed machine key or sealed while one waits, or a version someone saved meanwhile. A
 * refusal other than "link_invalid" leaves the link usable. Any other error is our failure.
 */
export async function connectTokens(input: {
  token: string;
  tokens: ConnectSealedToken[];
}): Promise<void> {
  const tokens = connectSaveRequestSchema.shape.tokens.safeParse(input.tokens);
  if (!tokens.success) throw new McpConnectError("invalid");
  const admin = createAdminClient();
  const link = await linkTarget(admin, input.token);
  if (!link) throw new McpConnectError("link_invalid");

  // Where each token may go is the catalog's word, never the browser's: its server's host.
  const settings = await workspaceSettings(link.installationId);
  const servers = settings ? podMcpServers(settings, link.podId) : [];
  const sealed = tokens.data.map((token) => {
    const server = servers.find((candidate) => candidate.name === token.server);
    if (!server) throw new McpConnectError("not_in_role");
    return {
      name: mcpTokenName(server.name, link.podId),
      version: token.version,
      ciphertext: token.ciphertext,
      fingerprint: token.fingerprint,
      destination: server.host,
    };
  });

  // One transaction: the link, the confirmed key and the versions are checked where it is stored.
  const { data, error } = await admin.rpc("connect_mcp_tokens", {
    p_token_hash: hashToken(input.token),
    p_tokens: sealed,
  });
  if (error) throw new Error(SAVE_ERROR);
  // What the page can do something about. Anything else is our failure: `wrong_pod` cannot come from
  // names made here, from the link's own pod.
  const refused = CONNECT_REFUSALS.find((code) => code === data);
  if (refused) throw new McpConnectError(refused);
  if (data !== "saved") throw new Error(SAVE_ERROR);
}

/**
 * Removes a pod's token for an MCP server (owner or admin): the machine takes it off the relay at its
 * next poll, and never uses that version again. It does not revoke the key at the service. A token
 * set on the machine for the pod is not this one, and stays.
 */
export async function removeMcpToken(input: {
  userId: string;
  installationId: string;
  podId: string;
  server: string;
}): Promise<void> {
  if (!POD_ID_PATTERN.test(input.podId) || !MCP_SERVER_NAME_PATTERN.test(input.server)) {
    throw new McpConnectError("forbidden");
  }
  const admin = createAdminClient();
  const installation = await authorize(admin, input.userId, input.installationId);
  const { data, error } = await admin.rpc("remove_sealed_secret", {
    p_installation_id: input.installationId,
    p_kind: MCP_TOKEN_KIND,
    p_name: mcpTokenName(input.server, input.podId),
    p_user_id: input.userId,
  });
  if (error) throw new Error(REMOVE_ERROR);
  if (data !== true) return; // none was stored: nothing happened, so nothing is recorded
  await writeAudit({
    orgId: installation.orgId,
    actorUserId: input.userId,
    action: "mcp_token.removed",
    details: {
      installation_id: input.installationId,
      name: installation.name,
      pod_id: input.podId,
      server: input.server,
    },
  }).catch(() => {
    throw new McpConnectError("removed_audit_failed");
  });
}
