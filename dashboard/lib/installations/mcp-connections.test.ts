import { describe, expect, it } from "vitest";

import type { WorkspaceSettings } from "@/lib/contracts";

import {
  mcpConnectionsView,
  podMcpServers,
  storedConnectLinks,
  storedMcpTokens,
} from "./mcp-connections";

const role = (alias: string, mcpServers?: string[]) => ({
  alias,
  repos: [],
  tools: [],
  egressHosts: [],
  mounts: [],
  ...(mcpServers ? { mcpServers } : {}),
});
const pod = (id: string, roleAlias: string, owner = "Alice Martin") => ({
  id,
  role: roleAlias,
  owner,
  developerKeys: ["ssh-ed25519 AAAA"],
  state: "running" as const,
});
const SETTINGS: WorkspaceSettings = {
  roles: [role("backend", ["linear"]), role("data")],
  pods: [
    pod("alice-backend", "backend"),
    pod("bob-backend", "backend", "Bob"),
    pod("carol-data", "data", "Carol"),
  ],
};
const NOW = new Date("2026-12-23T12:00:00Z");
const tokenRow = (name: string, patch: Record<string, unknown> = {}) => ({
  name,
  version: 2,
  saved_at: "2026-12-22T09:00:00Z",
  removed_at: null,
  ...patch,
});
const reported = (...secrets: Record<string, unknown>[]) => ({
  at: "2026-12-23T11:59:00Z",
  secrets: secrets.map((secret) => ({
    kind: "mcp_token",
    source: "dashboard",
    version: 2,
    state: "applied",
    ...secret,
  })) as never,
});
const view = (input: Partial<Parameters<typeof mcpConnectionsView>[0]> = {}) =>
  mcpConnectionsView({
    settings: SETTINGS,
    stored: [],
    links: [],
    reported: null,
    now: NOW,
    ...input,
  });

describe("podMcpServers", () => {
  it("gives the catalog's servers the pod's role names, and none for another role or pod", () => {
    expect(podMcpServers(SETTINGS, "alice-backend").map((server) => server.name)).toEqual([
      "linear",
    ]);
    expect(podMcpServers(SETTINGS, "carol-data")).toEqual([]);
    expect(podMcpServers(SETTINGS, "nobody")).toEqual([]);
  });

  it("leaves out a name this release's catalog does not have", () => {
    const settings = { ...SETTINGS, roles: [role("backend", ["github", "linear"]), role("data")] };
    expect(podMcpServers(settings, "alice-backend").map((server) => server.name)).toEqual([
      "linear",
    ]);
  });
});

describe("storedMcpTokens", () => {
  it("reads each row's server and pod from its name, and skips what is not a pod's token", () => {
    expect(
      storedMcpTokens([
        tokenRow("linear_alice-backend"),
        tokenRow("linear", { version: 1 }),
        { name: "linear_bob-backend" },
      ]),
    ).toEqual([
      {
        server: "linear",
        podId: "alice-backend",
        version: 2,
        savedAt: "2026-12-22T09:00:00Z",
        removedAt: null,
      },
    ]);
    expect(storedMcpTokens(null)).toEqual([]);
  });
});

describe("mcpConnectionsView", () => {
  it("lists each pod whose role names an MCP server, with each server, and no other pod", () => {
    const rows = view();
    expect(rows.map((row) => [row.podId, row.owner, row.role])).toEqual([
      ["alice-backend", "Alice Martin", "backend"],
      ["bob-backend", "Bob", "backend"],
    ]);
    expect(rows[0].servers).toEqual([
      { name: "linear", title: "Linear", status: { kind: "not-connected" }, removable: false },
    ]);
    expect(rows[0].link).toBeNull();
    expect(rows[0].connectable).toBe(true);
  });

  it("says connected, and since when, once the machine reports it applied the stored version", () => {
    const rows = view({
      stored: storedMcpTokens([tokenRow("linear_alice-backend")]),
      reported: reported({ name: "linear_alice-backend" }),
    });
    expect(rows[0].servers[0]).toMatchObject({
      status: { kind: "connected", since: "2026-12-22T09:00:00Z" },
      removable: true,
    });
    expect(rows[1].servers[0].status).toEqual({ kind: "not-connected" });
  });

  it("says saved and waiting for the machine until it reports that version", () => {
    const stored = storedMcpTokens([tokenRow("linear_alice-backend", { version: 3 })]);
    for (const report of [null, reported(), reported({ name: "linear_alice-backend" })]) {
      expect(view({ stored, reported: report })[0].servers[0]).toMatchObject({
        status: { kind: "waiting", since: "2026-12-22T09:00:00Z" },
        removable: true,
      });
    }
  });

  it("says what the machine could not do with it", () => {
    const stored = storedMcpTokens([tokenRow("linear_alice-backend")]);
    for (const state of ["older_version_refused", "destination_changed"] as const) {
      const rows = view({ stored, reported: reported({ name: "linear_alice-backend", state }) });
      expect(rows[0].servers[0].status).toEqual({ kind: "problem", reason: state });
    }
    for (const state of ["cannot_be_opened", "invalid"] as const) {
      const rows = view({
        stored,
        reported: reported({ name: "linear_alice-backend", state, version: null }),
      });
      expect(rows[0].servers[0].status).toEqual({ kind: "problem", reason: state });
    }
    // An unversioned problem reported before the token was saved is about the one before it.
    const before = {
      ...reported({ name: "linear_alice-backend", state: "invalid", version: null }),
      at: "2026-12-22T08:00:00Z",
    };
    expect(view({ stored, reported: before })[0].servers[0].status.kind).toBe("waiting");
  });

  it("says set on the machine, which wins and cannot be removed here", () => {
    const rows = view({
      stored: storedMcpTokens([tokenRow("linear_alice-backend")]),
      reported: reported({ name: "linear_alice-backend", source: "machine", version: null }),
    });
    expect(rows[0].servers[0]).toMatchObject({ status: { kind: "on-machine" }, removable: true });
    const none = view({
      reported: reported({ name: "linear_bob-backend", source: "machine", version: null }),
    });
    expect(none[1].servers[0]).toMatchObject({ status: { kind: "on-machine" }, removable: false });
  });

  it("treats a removed token as not connected", () => {
    const rows = view({
      stored: storedMcpTokens([
        tokenRow("linear_alice-backend", { removed_at: "2026-12-23T08:00:00Z" }),
      ]),
      reported: reported({ name: "linear_alice-backend" }),
    });
    expect(rows[0].servers[0]).toMatchObject({
      status: { kind: "not-connected" },
      removable: false,
    });
  });

  it("shows the link that waits for a pod: the last one made, unused and not expired", () => {
    const links = storedConnectLinks([
      {
        pod_id: "alice-backend",
        created_at: "2026-12-23T09:00:00Z",
        expires_at: "2026-12-24T09:00:00Z",
        used_at: null,
      },
      {
        pod_id: "alice-backend",
        created_at: "2026-12-22T09:00:00Z",
        expires_at: "2026-12-23T09:00:00Z",
        used_at: null,
      },
      {
        pod_id: "bob-backend",
        created_at: "2026-12-23T09:00:00Z",
        expires_at: "2026-12-24T09:00:00Z",
        used_at: "2026-12-23T10:00:00Z",
      },
      { pod_id: "nonsense" },
    ]);
    const rows = view({ links });
    expect(rows[0].link).toEqual({ expiresAt: "2026-12-24T09:00:00Z" });
    expect(rows[1].link).toBeNull();
    const later = view({ links, now: new Date("2026-12-24T09:00:01Z") });
    expect(later[0].link).toBeNull();
  });

  it("still shows a token whose server the role no longer names, so it can be removed", () => {
    const stored = storedMcpTokens([
      tokenRow("linear_carol-data"),
      tokenRow("jira_alice-backend"),
      tokenRow("linear_gone-pod"),
    ]);
    const rows = view({ stored });
    // carol-data's role names no MCP server: listed for its stored token only, and no link to make.
    const carol = rows.find((row) => row.podId === "carol-data");
    expect(carol).toMatchObject({
      connectable: false,
      servers: [{ name: "linear", title: "Linear", status: { kind: "unused" }, removable: true }],
    });
    // A server this release's catalog does not have is shown by its name.
    expect(
      rows[0].servers.map((server) => [server.name, server.title, server.status.kind]),
    ).toEqual([
      ["linear", "Linear", "not-connected"],
      ["jira", "jira", "unused"],
    ]);
    // A pod the settings no longer have has no row: its tokens went with it.
    expect(rows.map((row) => row.podId)).toEqual(["alice-backend", "bob-backend", "carol-data"]);
  });

  it("has no row without workspace settings", () => {
    expect(view({ settings: null })).toEqual([]);
  });
});
