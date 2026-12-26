import { beforeEach, describe, expect, it, vi } from "vitest";

type Result = { data: unknown; error: unknown };
const tables: Record<string, Result> = {};
const calls: [string, unknown[]][] = [];
vi.mock("@/lib/supabase/server", () => ({
  createServerSupabase: async () => ({
    from: (table: string) => {
      const chain: Record<string, unknown> = {};
      for (const method of ["select", "eq", "is", "order", "limit"]) {
        chain[method] = (...args: unknown[]) => {
          calls.push([`${table}.${method}`, args]);
          return chain;
        };
      }
      chain.then = (resolve: (value: Result) => unknown) => resolve(tables[table]);
      return chain;
    },
  }),
}));

import { loadMcpConnections } from "./load-mcp-connections";

const INSTALLATION = "2d8ce4b6-5d9a-4f9e-8f4e-7c3b2a9d1e33";

beforeEach(() => {
  calls.length = 0;
  tables.sealed_secrets = {
    data: [
      {
        name: "linear_alice-backend",
        version: 2,
        saved_at: "2026-12-22T09:00:00Z",
        removed_at: null,
      },
    ],
    error: null,
  };
  tables.mcp_connect_links = {
    data: [
      {
        pod_id: "alice-backend",
        created_at: "2026-12-23T09:00:00Z",
        expires_at: "2026-12-24T09:00:00Z",
        used_at: null,
      },
    ],
    error: null,
  };
});

describe("loadMcpConnections", () => {
  it("reads the installation's MCP tokens and connect links as the page shows them", async () => {
    expect(await loadMcpConnections(INSTALLATION)).toEqual({
      tokens: [
        {
          server: "linear",
          podId: "alice-backend",
          version: 2,
          savedAt: "2026-12-22T09:00:00Z",
          removedAt: null,
        },
      ],
      links: [
        {
          podId: "alice-backend",
          createdAt: "2026-12-23T09:00:00Z",
          expiresAt: "2026-12-24T09:00:00Z",
          usedAt: null,
        },
      ],
    });
    expect(calls).toContainEqual(["sealed_secrets.eq", ["kind", "mcp_token"]]);
    expect(calls).toContainEqual(["sealed_secrets.eq", ["installation_id", INSTALLATION]]);
    expect(calls).toContainEqual(["mcp_connect_links.eq", ["installation_id", INSTALLATION]]);
  });

  it("never asks for a ciphertext or a link's hash", async () => {
    await loadMcpConnections(INSTALLATION);
    const selected = calls.filter(([name]) => name.endsWith(".select")).flatMap(([, args]) => args);
    expect(selected.join(",")).not.toMatch(/ciphertext|token_hash|\*/);
  });

  it("throws when either cannot be read", async () => {
    tables.mcp_connect_links = { data: null, error: { message: "down" } };
    await expect(loadMcpConnections(INSTALLATION)).rejects.toThrow(
      "Could not load the MCP connections.",
    );
  });
});
