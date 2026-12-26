import type { ConnectErrorCode } from "@/lib/server/github-connect";

// What the GitHub page says after a connect, from its query string. Only codes the dashboard set
// are shown; anything else in the URL is ignored rather than echoed.

const MESSAGES: Record<ConnectErrorCode, string> = {
  not_configured: "The GitHub App is not configured on this dashboard yet.",
  forbidden: "Only an owner or admin of the organization can connect GitHub.",
  invalid_state: "This link has expired or was already used. Start again with Connect GitHub.",
  cancelled: "GitHub was not connected: the authorization was cancelled.",
  not_yours: "GitHub did not confirm that you can see this installation, so it was not connected.",
  claimed: "This GitHub installation is already connected to another organization.",
  failed: "GitHub could not be connected. Try again.",
};

export type ConnectNotice = { kind: "success" | "error"; message: string };

export function connectNotice(query: {
  connected?: string | string[];
  error?: string | string[];
}): ConnectNotice | null {
  if (typeof query.error === "string" && Object.hasOwn(MESSAGES, query.error)) {
    return { kind: "error", message: MESSAGES[query.error as ConnectErrorCode] };
  }
  if (query.connected === "1") return { kind: "success", message: "GitHub is connected." };
  return null;
}
