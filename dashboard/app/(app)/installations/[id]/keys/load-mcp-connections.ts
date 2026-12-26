import "server-only";

import { MCP_TOKEN_KIND } from "@/lib/contracts";
import {
  type StoredConnectLink,
  storedConnectLinks,
  type StoredMcpToken,
  storedMcpTokens,
} from "@/lib/installations/mcp-connections";
import { createServerSupabase } from "@/lib/supabase/server";

// What the Keys & access page reads for its MCP connections (#347, ADR 20): each pod's stored token per
// MCP server (never its ciphertext), and the connect links made (never their hash). Read as the
// logged-in user, so row level security decides what is visible. A failed query throws.

const LOAD_ERROR = "Could not load the MCP connections.";

/** Far more than the links that can wait at once: one per pod, and the used ones are history. */
const LINKS_READ = 500;

export async function loadMcpConnections(
  installationId: string,
): Promise<{ tokens: StoredMcpToken[]; links: StoredConnectLink[] }> {
  const supabase = await createServerSupabase();
  const [tokens, links] = await Promise.all([
    supabase
      .from("sealed_secrets")
      .select("name, version, saved_at, removed_at")
      .eq("installation_id", installationId)
      .eq("kind", MCP_TOKEN_KIND),
    supabase
      .from("mcp_connect_links")
      .select("pod_id, created_at, expires_at, used_at")
      .eq("installation_id", installationId)
      .is("used_at", null)
      .order("created_at", { ascending: false })
      .limit(LINKS_READ),
  ]);
  if (tokens.error || links.error) throw new Error(LOAD_ERROR);
  return { tokens: storedMcpTokens(tokens.data), links: storedConnectLinks(links.data) };
}
