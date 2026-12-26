import Link from "next/link";

import { formatUtcDateTime } from "@/lib/installations/format";
import type {
  McpConnectionRow,
  McpConnectionStatus,
  McpTokenProblem,
} from "@/lib/installations/mcp-connections";

import { KeyStatusBadge } from "./key-status-badge";
import { ConnectLinkButton, RemoveMcpTokenButton } from "./mcp-connection-buttons";
import type { ChainState } from "./trust-chain";

const PROBLEMS: Record<McpTokenProblem, string> = {
  cannot_be_opened:
    "The machine cannot open it: it was sealed to another machine key. Its developer connects again through a new link.",
  invalid:
    "The machine refused it: it is not a token for this pod. Its developer connects again through a new link.",
  older_version_refused:
    "It is older than one the machine was given, or was removed. Its developer connects again through a new link.",
  destination_changed:
    "It was sealed for another address than its server's. Its developer connects again through a new link.",
};

/** How a status stands, for its badge, and in words. */
function shown(status: McpConnectionStatus): { state: ChainState; text: string } {
  switch (status.kind) {
    case "connected":
      return { state: "ok", text: `Connected since ${formatUtcDateTime(status.since)}` };
    case "waiting":
      return {
        state: "waiting",
        text: `Saved, waiting for the machine (since ${formatUtcDateTime(status.since)})`,
      };
    case "on-machine":
      return { state: "ok", text: "Set on the machine, which wins over one saved here" };
    case "problem":
      return { state: "error", text: PROBLEMS[status.reason] };
    case "not-connected":
      return { state: "action", text: "Not connected" };
    case "unused":
      return { state: "waiting", text: "Saved, not used: the role no longer names this server" };
  }
}

/**
 * MCP connections (#347, ADR 20): for each pod whose role names an MCP server, whether its developer
 * gave their own token for each, and since when; for an owner or admin, a connect link to send to the
 * pod's developer, and Remove. The dashboard never has a token, so there is nothing of it to show.
 */
export function McpConnectionsSection({
  installationId,
  rows,
  canManage,
}: {
  installationId: string;
  rows: McpConnectionRow[];
  canManage: boolean;
}) {
  const note = (text: React.ReactNode) => <p className="text-muted-foreground text-sm">{text}</p>;
  return (
    <section aria-labelledby="keys-mcp-connections" className="space-y-4">
      <h2 id="keys-mcp-connections" className="text-lg font-semibold">
        MCP connections
      </h2>
      {note(
        "Each developer's own key for the services their agent uses through MCP (Linear…), so the service shows the real person, with their own rights. You send the pod's developer a connect link; they paste their key on a page that needs no account, and their browser seals it so that only the machine can open it. Podded stores it but cannot read it, and it never enters the pod: the MCP relay on the machine uses it, for that pod only.",
      )}
      {rows.length === 0 ? (
        note(
          <>
            No pod&apos;s role names an MCP server yet. Choose them on the{" "}
            <Link href={`/installations/${installationId}/roles`} className="underline">
              Roles
            </Link>{" "}
            page.
          </>,
        )
      ) : (
        <div className="overflow-x-auto rounded-xl border">
          <table className="w-full text-left text-sm">
            <thead className="text-muted-foreground border-b text-xs">
              <tr>
                <th scope="col" className="px-4 py-2 font-medium">
                  Pod
                </th>
                <th scope="col" className="px-4 py-2 font-medium">
                  Service
                </th>
                <th scope="col" className="px-4 py-2 font-medium">
                  Connect link
                </th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {rows.map((row) => (
                <tr key={row.podId} className="align-top">
                  <th scope="row" className="px-4 py-3 font-normal">
                    <code className="font-medium">{row.podId}</code>
                    <span className="text-muted-foreground block">{row.owner}</span>
                    <span className="text-muted-foreground block text-xs">role {row.role}</span>
                  </th>
                  <td className="px-4 py-3">
                    <ul className="space-y-3">
                      {row.servers.map((server) => {
                        const { state, text } = shown(server.status);
                        return (
                          <li key={server.name} className="space-y-1.5">
                            <span className="font-medium">{server.title}</span>{" "}
                            <KeyStatusBadge state={state}>{text}</KeyStatusBadge>
                            {canManage && server.removable ? (
                              <div>
                                <RemoveMcpTokenButton
                                  installationId={installationId}
                                  podId={row.podId}
                                  server={server.name}
                                  title={server.title}
                                />
                              </div>
                            ) : null}
                          </li>
                        );
                      })}
                    </ul>
                  </td>
                  <td className="space-y-2 px-4 py-3">
                    {row.link ? (
                      <p className="text-muted-foreground">
                        A link waits for this pod&apos;s developer until{" "}
                        {formatUtcDateTime(row.link.expiresAt)}. Making another ends it.
                      </p>
                    ) : null}
                    {canManage && row.connectable ? (
                      <ConnectLinkButton
                        installationId={installationId}
                        podId={row.podId}
                        owner={row.owner}
                      />
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {canManage || rows.length === 0 ? null : note("An owner or admin makes connect links.")}
    </section>
  );
}
