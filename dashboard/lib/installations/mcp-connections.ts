import { z } from "zod";

import {
  MCP_TOKEN_KIND,
  mcpTokenName,
  parseMcpTokenName,
  POD_ID_PATTERN,
  type WorkspaceSettings,
} from "@/lib/contracts";
import { type McpServer, mcpServer } from "@/lib/tool-catalog";

import type { ReportedSecrets } from "./provider-key";

// MCP connections (#347, ADR 20) as the Keys & access page shows them: for each pod whose role names
// an MCP server, and each of those servers, whether the pod's developer gave their own token, and
// since when. The dashboard never has a token: what it knows comes from what it stored (the version,
// when) and from what the machine reports it did with it.

/**
 * The MCP servers of a pod: the ones its role names that this release's catalog has, in the role's
 * order. None for a pod the settings do not have.
 */
export function podMcpServers(settings: WorkspaceSettings, podId: string): McpServer[] {
  const pod = settings.pods.find((candidate) => candidate.id === podId);
  const role = pod && settings.roles.find((candidate) => candidate.alias === pod.role);
  return (role?.mcpServers ?? []).flatMap((name) => mcpServer(name) ?? []);
}

/** A pod's stored token for a server, as the page reads it: never the ciphertext. */
export type StoredMcpToken = {
  server: string;
  podId: string;
  version: number;
  savedAt: string;
  /** When it was removed (its version is kept), or null while it is stored. */
  removedAt: string | null;
};

const tokenRow = z.object({
  name: z.string(),
  version: z.number().int().min(1),
  saved_at: z.string(),
  removed_at: z.string().nullable(),
});

/** The sealed_secrets rows of kind `mcp_token` that read as a pod's token; anything else is skipped. */
export function storedMcpTokens(value: unknown): StoredMcpToken[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const row = tokenRow.safeParse(item);
    const named = row.success ? parseMcpTokenName(row.data.name) : null;
    if (!row.success || !named) return [];
    return [
      {
        ...named,
        version: row.data.version,
        savedAt: row.data.saved_at,
        removedAt: row.data.removed_at,
      },
    ];
  });
}

/** A connect link as stored: never its token, nor its hash. */
export type StoredConnectLink = {
  podId: string;
  createdAt: string;
  expiresAt: string;
  usedAt: string | null;
};

const linkRow = z.object({
  pod_id: z.string().regex(POD_ID_PATTERN),
  created_at: z.string(),
  expires_at: z.string(),
  used_at: z.string().nullable(),
});

export function storedConnectLinks(value: unknown): StoredConnectLink[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const row = linkRow.safeParse(item);
    if (!row.success) return [];
    const { pod_id, created_at, expires_at, used_at } = row.data;
    return [{ podId: pod_id, createdAt: created_at, expiresAt: expires_at, usedAt: used_at }];
  });
}

/** What the machine said it could not do with a stored token. */
const PROBLEMS = [
  "cannot_be_opened",
  "invalid",
  "older_version_refused",
  "destination_changed",
] as const;
export type McpTokenProblem = (typeof PROBLEMS)[number];
const isProblem = (state: string): state is McpTokenProblem =>
  (PROBLEMS as readonly string[]).includes(state);

/**
 * How a pod stands with a server:
 * - `not-connected`: no token is stored (or it was removed);
 * - `waiting`: one is stored, and the machine has not reported applying that version yet;
 * - `connected`: the machine gave the stored version to the relay; `since` is when it was saved;
 * - `problem`: the machine could not use it, and why;
 * - `on-machine`: a token is set on the machine for this pod, which wins over one stored here;
 * - `unused`: a token is stored for a server the pod's role no longer names: it is kept, and used
 *   again if the role names the server again, until it is removed here.
 */
export type McpConnectionStatus =
  | { kind: "not-connected" }
  | { kind: "waiting"; since: string }
  | { kind: "connected"; since: string }
  | { kind: "problem"; reason: McpTokenProblem }
  | { kind: "on-machine" }
  | { kind: "unused" };

export type McpConnectionServer = {
  name: string;
  title: string;
  status: McpConnectionStatus;
  /** Whether a token is stored here that Remove would take off. */
  removable: boolean;
};

export type McpConnectionRow = {
  podId: string;
  owner: string;
  role: string;
  /** Whether a connect link can be made: the pod's role names an MCP server of the catalog. */
  connectable: boolean;
  servers: McpConnectionServer[];
  /** The connect link that waits for this pod's developer, or null. */
  link: { expiresAt: string } | null;
};

function statusOf(
  held: StoredMcpToken | undefined,
  said: ReportedSecrets["secrets"][number] | undefined,
  reportedAt: string | null,
): McpConnectionStatus {
  if (said?.source === "machine") return { kind: "on-machine" };
  if (!held) return { kind: "not-connected" };
  if (said) {
    if (said.version === held.version) {
      if (said.state === "applied") return { kind: "connected", since: held.savedAt };
      if (isProblem(said.state)) return { kind: "problem", reason: said.state };
    }
    // A state without a version counts only when it was reported after this token was saved.
    if (
      said.version === null &&
      isProblem(said.state) &&
      reportedAt !== null &&
      Date.parse(reportedAt) > Date.parse(held.savedAt)
    ) {
      return { kind: "problem", reason: said.state };
    }
  }
  return { kind: "waiting", since: held.savedAt };
}

/**
 * The rows of the page's MCP connections section, in the settings' order of pods: each pod whose role
 * names an MCP server, with those servers, and after them any server it still has a token stored for
 * that its role no longer names, so that token can be seen and removed.
 */
export function mcpConnectionsView(input: {
  settings: WorkspaceSettings | null;
  stored: readonly StoredMcpToken[];
  links: readonly StoredConnectLink[];
  reported: ReportedSecrets | null;
  now: Date;
}): McpConnectionRow[] {
  const { settings, stored, links, reported, now } = input;
  if (!settings) return [];
  return settings.pods.flatMap((pod) => {
    const servers = podMcpServers(settings, pod.id);
    const held = stored.filter((token) => token.podId === pod.id && token.removedAt === null);
    const left = held.filter((token) => !servers.some((server) => server.name === token.server));
    if (servers.length === 0 && left.length === 0) return [];
    const waiting = links
      .filter(
        (link) =>
          link.podId === pod.id &&
          link.usedAt === null &&
          Date.parse(link.expiresAt) > now.getTime(),
      )
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0];
    return [
      {
        podId: pod.id,
        owner: pod.owner,
        role: pod.role,
        connectable: servers.length > 0,
        link: waiting ? { expiresAt: waiting.expiresAt } : null,
        servers: [
          ...servers.map((server) => {
            const token = held.find((candidate) => candidate.server === server.name);
            const said = reported?.secrets.find(
              (secret) =>
                secret.kind === MCP_TOKEN_KIND && secret.name === mcpTokenName(server.name, pod.id),
            );
            return {
              name: server.name,
              title: server.title,
              status: statusOf(token, said, reported?.at ?? null),
              removable: token !== undefined,
            };
          }),
          ...left.map((token) => ({
            name: token.server,
            title: mcpServer(token.server)?.title ?? token.server,
            status: { kind: "unused" } as const,
            removable: true,
          })),
        ],
      },
    ];
  });
}
