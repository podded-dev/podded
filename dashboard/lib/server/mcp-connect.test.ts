import { createHash } from "node:crypto";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { connectOpenResponseSchema, MCP_CONNECT_TOKEN_PATTERN } from "@/lib/contracts";
import { readJsonFixture } from "@/lib/render/golden.test-helper";

const INSTALLATION = "0b8f6a3e-2c1d-4f7a-9e55-3d2a1c4b6e70";
const ORG = "0b6ac2f4-3b7e-4d7c-8d2c-5a1f0e7b9c11";
const USER = "7b1f2c3d-4e5f-4a6b-8c9d-0e1f2a3b4c5d";
const TOKEN = "mcl_" + "A".repeat(43);
const HASH = createHash("sha256").update(TOKEN).digest("hex");
const PLAIN_KEY = "lin_api_0123456789abcdef0123456789abcdef";
const SEALED = (
  readJsonFixture("api/secrets-response.json") as {
    secrets: { fingerprint: string; ciphertext: string }[];
  }
).secrets[0];
const SAVED_AT = "2026-12-21T08:00:00Z";
const RECIPIENT = "age17skzq8ksmgm688agygthln8657rsne7m3cn8dau4gmnaxy4ytuzq6mvg9a";

type Result = { data: unknown; error: unknown };
/** What each table answers a select, and each function a call. */
let tables: Record<string, Result> = {};
let rpcs: Record<string, Result> = {};
const rpcCalls: { name: string; args: Record<string, unknown> }[] = [];
const selected: [string, unknown[]][] = [];
vi.mock("./admin-client", () => ({
  createAdminClient: () => ({
    from: (table: string) => {
      const chain: Record<string, unknown> = {};
      for (const method of ["select", "eq", "in", "is", "order", "limit"]) {
        chain[method] = (...args: unknown[]) => {
          selected.push([`${table}.${method}`, args]);
          return chain;
        };
      }
      chain.maybeSingle = async () => tables[table];
      chain.then = (resolve: (result: Result) => unknown) => resolve(tables[table]);
      return chain;
    },
    rpc: async (name: string, args: Record<string, unknown>) => {
      rpcCalls.push({ name, args });
      return rpcs[name] ?? { data: null, error: { message: `unexpected call of ${name}` } };
    },
  }),
}));

const managed = vi.fn();
vi.mock("./installation-access", () => ({
  managedInstallation: (...args: unknown[]) => managed(...args),
}));

const latest = vi.fn();
vi.mock("./agent-settings", () => ({ getLatestSettings: (id: string) => latest(id) }));

const writeAudit = vi.fn();
vi.mock("./audit", () => ({ writeAudit: (...args: unknown[]) => writeAudit(...args) }));

import {
  connectTokens,
  createConnectLink,
  McpConnectError,
  openConnectLink,
  removeMcpToken,
} from "./mcp-connect";

const role = (alias: string, mcpServers?: string[]) => ({
  alias,
  repos: [],
  tools: [],
  egressHosts: [],
  mounts: [],
  ...(mcpServers ? { mcpServers } : {}),
});
const pod = (id: string, roleAlias: string) => ({
  id,
  role: roleAlias,
  owner: "Alice Martin",
  developerKeys: [
    "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGq3b6Zt9g1yC0Qq4bq8cEJ0r2Tz3G7wK1Lw5n9X0aBc",
  ],
  state: "running",
});
const SETTINGS = {
  roles: [role("backend", ["linear"]), role("data")],
  pods: [pod("alice-backend", "backend"), pod("bob-data", "data")],
};
const sealed = { server: "linear", version: 1, ...SEALED } as const;
const sealedToken = (patch: Record<string, unknown> = {}) => ({
  server: sealed.server,
  version: sealed.version,
  fingerprint: SEALED.fingerprint,
  ciphertext: SEALED.ciphertext,
  ...patch,
});

beforeEach(() => {
  rpcCalls.length = 0;
  tables = {
    installations: { data: { name: "Server 1", mode: "workspaces" }, error: null },
    machine_keys: {
      data: [
        {
          recipient: RECIPIENT,
          fingerprint: SEALED.fingerprint,
          reported_at: "2026-12-20T08:00:00Z",
          last_reported_at: "2026-12-23T08:00:00Z",
          confirmed_at: "2026-12-20T09:00:00Z",
          confirmed_by: USER,
          superseded_at: null,
          dismissed_at: null,
        },
      ],
      error: null,
    },
    sealed_secrets: { data: [], error: null },
  };
  rpcs = {
    create_mcp_connect_link: { data: "2026-12-24T10:00:00+00:00", error: null },
    open_mcp_connect_link: {
      data: [
        {
          installation_id: INSTALLATION,
          pod_id: "alice-backend",
          expires_at: "2026-12-24T10:00:00+00:00",
        },
      ],
      error: null,
    },
    connect_mcp_tokens: { data: "saved", error: null },
    remove_sealed_secret: { data: true, error: null },
  };
  managed.mockReset().mockResolvedValue({ orgId: ORG, name: "Server 1", mode: "workspaces" });
  latest.mockReset().mockResolvedValue({ version: 4, settings: SETTINGS });
  writeAudit.mockReset().mockResolvedValue(undefined);
});

const refusal = async (promise: Promise<unknown>) => {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(McpConnectError);
  return (error as McpConnectError).code;
};

describe("createConnectLink", () => {
  const create = (podId = "alice-backend") =>
    createConnectLink({ userId: USER, installationId: INSTALLATION, podId });

  it("makes a link for the pod, stores only its hash, valid 24 hours, and records who made it", async () => {
    const link = await create();
    expect(link.token).toMatch(MCP_CONNECT_TOKEN_PATTERN);
    expect(link.expiresAt).toBe("2026-12-24T10:00:00+00:00");
    expect(rpcCalls).toEqual([
      {
        name: "create_mcp_connect_link",
        args: {
          p_installation_id: INSTALLATION,
          p_pod_id: "alice-backend",
          p_token_hash: createHash("sha256").update(link.token).digest("hex"),
          p_ttl_seconds: 86400,
          p_user_id: USER,
        },
      },
    ]);
    expect(JSON.stringify(rpcCalls)).not.toContain(link.token);
    expect(writeAudit).toHaveBeenCalledWith({
      orgId: ORG,
      actorUserId: USER,
      action: "mcp_link.created",
      details: { installation_id: INSTALLATION, name: "Server 1", pod_id: "alice-backend" },
    });
    expect(JSON.stringify(writeAudit.mock.calls)).not.toContain(link.token);
  });

  it("is for an owner or admin only, and an unknown installation looks the same", async () => {
    managed.mockResolvedValue(null);
    expect(await refusal(create())).toBe("forbidden");
    expect(rpcCalls).toEqual([]);
  });

  it("is refused for a pod the settings do not have", async () => {
    expect(await refusal(create("carol-backend"))).toBe("no_pod");
    expect(rpcCalls).toEqual([]);
  });

  it("is refused for a pod whose role names no MCP server of the catalog", async () => {
    expect(await refusal(create("bob-data"))).toBe("no_servers");
    latest.mockResolvedValue({
      version: 5,
      settings: { ...SETTINGS, roles: [role("backend", ["not-in-catalog"]), role("data")] },
    });
    expect(await refusal(create())).toBe("no_servers");
    expect(rpcCalls).toEqual([]);
  });

  it("is refused outside workspace mode", async () => {
    managed.mockResolvedValue({ orgId: ORG, name: "Server 1", mode: "chat" });
    expect(await refusal(create())).toBe("not_workspaces");
  });
});

describe("openConnectLink", () => {
  it("says what the link is for: the pod, its role's servers and the machine key to seal to", async () => {
    const opened = await openConnectLink(TOKEN);
    expect(rpcCalls).toEqual([{ name: "open_mcp_connect_link", args: { p_token_hash: HASH } }]);
    expect(connectOpenResponseSchema.safeParse(opened).error?.issues ?? []).toEqual([]);
    expect(opened).toMatchObject({
      installation_id: INSTALLATION,
      installation_name: "Server 1",
      pod_id: "alice-backend",
      machine_key: { recipient: RECIPIENT, fingerprint: SEALED.fingerprint },
      servers: [
        {
          name: "linear",
          title: "Linear",
          host: "mcp.linear.app",
          version: 1,
          connected: false,
        },
      ],
    });
  });

  it("reads the versions of this pod's tokens only, however many the installation has", async () => {
    selected.length = 0;
    await openConnectLink(TOKEN);
    expect(selected).toContainEqual(["sealed_secrets.in", ["name", ["linear_alice-backend"]]]);
  });

  it("gives the next version of a token already stored, removed or not", async () => {
    tables.sealed_secrets = {
      data: [
        { name: "linear_alice-backend", version: 3, saved_at: SAVED_AT, removed_at: null },
        { name: "linear_bob-data", version: 7, saved_at: SAVED_AT, removed_at: null },
      ],
      error: null,
    };
    expect((await openConnectLink(TOKEN))?.servers[0]).toMatchObject({
      version: 4,
      connected: true,
    });
    tables.sealed_secrets = {
      data: [
        {
          name: "linear_alice-backend",
          version: 3,
          saved_at: SAVED_AT,
          removed_at: "2026-12-22T08:00:00Z",
        },
      ],
      error: null,
    };
    expect((await openConnectLink(TOKEN))?.servers[0]).toMatchObject({
      version: 4,
      connected: false,
    });
  });

  it("is nothing for a link that is unknown, used or expired, or not a link at all", async () => {
    rpcs.open_mcp_connect_link = { data: [], error: null };
    expect(await openConnectLink(TOKEN)).toBeNull();
    rpcCalls.length = 0;
    expect(await openConnectLink("enr_" + "A".repeat(43))).toBeNull();
    expect(rpcCalls).toEqual([]);
  });

  it("gives no key to seal to while a machine key waits for a decision, or none is confirmed", async () => {
    const [confirmed] = tables.machine_keys.data as Record<string, unknown>[];
    tables.machine_keys = {
      data: [
        confirmed,
        {
          ...confirmed,
          recipient: "age1" + "q".repeat(58),
          fingerprint: "2222 2222 2222 2222 2222 2222 2222 2222",
          confirmed_at: null,
          confirmed_by: null,
        },
      ],
      error: null,
    };
    expect((await openConnectLink(TOKEN))?.machine_key).toBeNull();
    tables.machine_keys = { data: [], error: null };
    expect((await openConnectLink(TOKEN))?.machine_key).toBeNull();
  });

  it("is nothing once the pod is gone or its role names no server any more", async () => {
    latest.mockResolvedValue({ version: 5, settings: { ...SETTINGS, pods: [] } });
    expect(await openConnectLink(TOKEN)).toBeNull();
    latest.mockResolvedValue({
      version: 6,
      settings: { ...SETTINGS, roles: [role("backend"), role("data")] },
    });
    expect(await openConnectLink(TOKEN)).toBeNull();
  });

  it("throws when the database cannot be read: our failure, not a bad link", async () => {
    rpcs.open_mcp_connect_link = { data: null, error: { message: "down" } };
    await expect(openConnectLink(TOKEN)).rejects.not.toBeInstanceOf(McpConnectError);
  });
});

describe("connectTokens", () => {
  const connect = (tokens: unknown[] = [sealedToken()]) =>
    connectTokens({ token: TOKEN, tokens: tokens as never });

  it("stores each ciphertext for the link's pod and its server's host, and spends the link", async () => {
    await connect();
    expect(rpcCalls.at(-1)).toEqual({
      name: "connect_mcp_tokens",
      args: {
        p_token_hash: HASH,
        p_tokens: [
          {
            name: "linear_alice-backend",
            version: 1,
            ciphertext: SEALED.ciphertext,
            fingerprint: SEALED.fingerprint,
            destination: "mcp.linear.app",
          },
        ],
      },
    });
  });

  it("never passes the link's token on, only its hash", async () => {
    await connect();
    expect(JSON.stringify(rpcCalls)).not.toContain(TOKEN);
  });

  it("refuses a plain key in any field before anything is stored", async () => {
    expect(await refusal(connect([sealedToken({ value: PLAIN_KEY })]))).toBe("invalid");
    expect(await refusal(connect([sealedToken({ ciphertext: PLAIN_KEY })]))).toBe("invalid");
    expect(rpcCalls).toEqual([]);
  });

  it("refuses a server that is not one of the pod's role, or not in the catalog", async () => {
    expect(await refusal(connect([sealedToken({ server: "sentry" })]))).toBe("not_in_role");
    expect(rpcCalls.map((call) => call.name)).toEqual(["open_mcp_connect_link"]);
  });

  it("refuses a link that is unknown, used or expired", async () => {
    rpcs.open_mcp_connect_link = { data: [], error: null };
    expect(await refusal(connect())).toBe("link_invalid");
    // Spent between opening and storing: the database decides.
    rpcs.open_mcp_connect_link = {
      data: [{ installation_id: INSTALLATION, pod_id: "alice-backend", expires_at: "x" }],
      error: null,
    };
    rpcs.connect_mcp_tokens = { data: "link_invalid", error: null };
    expect(await refusal(connect())).toBe("link_invalid");
  });

  it.each(["changed", "key_changed", "key_pending"] as const)(
    "says %s as the database decided it",
    async (code) => {
      rpcs.connect_mcp_tokens = { data: code, error: null };
      expect(await refusal(connect())).toBe(code);
    },
  );

  it("throws for anything else: our failure", async () => {
    rpcs.connect_mcp_tokens = { data: "wrong_pod", error: null };
    await expect(connect()).rejects.not.toBeInstanceOf(McpConnectError);
    rpcs.connect_mcp_tokens = { data: null, error: { message: "down" } };
    await expect(connect()).rejects.not.toBeInstanceOf(McpConnectError);
  });
});

describe("removeMcpToken", () => {
  const remove = (server = "linear") =>
    removeMcpToken({ userId: USER, installationId: INSTALLATION, podId: "alice-backend", server });

  it("removes the pod's token for the server and records who did it", async () => {
    await remove();
    expect(rpcCalls).toEqual([
      {
        name: "remove_sealed_secret",
        args: {
          p_installation_id: INSTALLATION,
          p_kind: "mcp_token",
          p_name: "linear_alice-backend",
          p_user_id: USER,
        },
      },
    ]);
    expect(writeAudit).toHaveBeenCalledWith({
      orgId: ORG,
      actorUserId: USER,
      action: "mcp_token.removed",
      details: {
        installation_id: INSTALLATION,
        name: "Server 1",
        pod_id: "alice-backend",
        server: "linear",
      },
    });
  });

  it("is for an owner or admin only", async () => {
    managed.mockResolvedValue(null);
    expect(await refusal(remove())).toBe("forbidden");
    expect(rpcCalls).toEqual([]);
  });

  it("refuses names that are not a server's and a pod's", async () => {
    expect(await refusal(remove("linear_x"))).toBe("forbidden");
    expect(rpcCalls).toEqual([]);
  });

  it("records nothing when there was no token to remove", async () => {
    rpcs.remove_sealed_secret = { data: false, error: null };
    await remove();
    expect(writeAudit).not.toHaveBeenCalled();
  });
});
