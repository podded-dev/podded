import { beforeEach, describe, expect, it, vi } from "vitest";

type Result = { data: unknown; error: unknown };
const results: Record<string, Result> = {};
const calls: { table: string; method: string; args: unknown[] }[] = [];

vi.mock("@/lib/supabase/server", () => ({
  createServerSupabase: async () => ({
    from: (table: string) => {
      const chain: Record<string, unknown> = {};
      for (const method of ["select", "order", "limit", "eq", "or"]) {
        chain[method] = (...args: unknown[]) => {
          calls.push({ table, method, args });
          return chain;
        };
      }
      chain.then = (resolve: (value: Result) => unknown) => resolve(results[table]);
      return chain;
    },
  }),
}));

const revokedInstallations = vi.fn();
vi.mock("@/lib/server/revoked-installations", () => ({
  revokedInstallations: (...args: unknown[]) => revokedInstallations(...args),
}));

let offered: string | null = null;
vi.mock("@/lib/install-script/build", () => ({
  readInstallScriptConfig: () => (offered ? { version: offered } : null),
}));

import { loadAttention } from "./load-attention";

const A = "0b6ac2f4-3b7e-4d7c-8d2c-5a1f0e7b9c11";
const B = "1c7bd3a5-4c8f-4e8d-9e3d-6b2a1f8c0d22";
const API = "https://github.com/acme/api.git";
const SSH_KEY = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl";

const settings = (egressHosts: string[] = []) => ({
  roles: [
    { alias: "backend", repos: [{ url: API, access: "read" }], tools: [], egressHosts, mounts: [] },
  ],
  pods: [
    {
      id: "alice-api",
      role: "backend",
      owner: "alice",
      developerKeys: [SSH_KEY],
      state: "stopped",
    },
  ],
});

/** A connected workspace installation as the query returns it, with nothing wrong. */
const row = (id: string, overrides: Record<string, unknown> = {}) => ({
  id,
  state: "ok",
  last_seen_at: new Date().toISOString(),
  applied_version: 2,
  pods: [],
  repos: [{ url: API, key_present: true, access: "ok" }],
  secrets: null,
  secrets_reported_at: null,
  blocked_hosts: [],
  release_version: "1.4.0",
  target_release_version: null,
  target_release_at: null,
  status_reports: [{ error: null, selfcheck: null }],
  settings_versions: [{ version: 2, settings: settings() }],
  machine_keys: [],
  sealed_secrets: [],
  blocked_host_dismissals: [],
  ...overrides,
});
const refused = {
  pod: "alice-api",
  host: "crates.io",
  count: 2,
  first: "2026-12-28T09:00:00Z",
  last: "2026-12-29T09:00:00Z",
};

const kinds = async (id: string) => (await loadAttention()).get(id)?.map((item) => item.kind);

beforeEach(() => {
  calls.length = 0;
  offered = "1.4.0";
  results.installations = { data: [], error: null };
  results.settings_versions = { data: [], error: null };
  revokedInstallations.mockReset().mockResolvedValue(new Set());
});

describe("loadAttention", () => {
  it("gives each installation its list, empty when nothing is wrong", async () => {
    results.installations = {
      data: [
        row(A),
        row(B, {
          status_reports: [
            {
              error: null,
              selfcheck: { passed: 3, failed: 1, skipped: 0, lockdown_enabled: false, checks: [] },
            },
          ],
          repos: [{ url: API, key_present: true, access: "unauthorized" }],
          machine_keys: [
            {
              recipient: "age17skzq8ksmgm688agygthln8657rsne7m3cn8dau4gmnaxy4ytuzq6mvg9a",
              fingerprint: "1621 f426 e5da ea78 8939 9243 1d76 9033",
              reported_at: "2026-12-20T09:00:00Z",
              last_reported_at: "2026-12-29T09:00:00Z",
              confirmed_at: null,
              confirmed_by: null,
              superseded_at: null,
              dismissed_at: null,
            },
          ],
          blocked_hosts: [refused],
          release_version: "1.3.0",
        }),
      ],
      error: null,
    };
    expect(await kinds(A)).toEqual([]);
    expect(await kinds(B)).toEqual([
      "lockdown-off",
      "selfcheck-failed",
      "machine-key",
      "repository",
      "refused-hosts",
      "update",
    ]);
  });

  it("leaves out a dismissed host", async () => {
    const dismissal = { role: "backend", host: "crates.io", dismissed_through: refused.last };
    results.installations = {
      data: [row(A, { blocked_hosts: [refused], blocked_host_dismissals: [dismissal] })],
      error: null,
    };
    expect(await kinds(A)).toEqual([]);
  });

  it("reads the settings the machine applied when they are not the newest, only for refused hosts", async () => {
    // The newest settings no longer allow the host; the ones on the machine still do.
    results.installations = {
      data: [
        row(A, { blocked_hosts: [refused], applied_version: 1 }),
        row(B, { applied_version: 1 }),
      ],
      error: null,
    };
    results.settings_versions = {
      data: [{ installation_id: A, version: 1, settings: settings(["crates.io"]) }],
      error: null,
    };
    expect(await kinds(A)).toEqual([]);
    results.settings_versions = { data: [], error: null };
    expect(await kinds(A)).toEqual(["refused-hosts"]);
    expect(
      calls
        .filter((call) => call.method === "or")
        .slice(0, 1)
        .map((call) => call.args),
    ).toEqual([[`and(installation_id.eq.${A},version.eq.1)`]]);
  });

  it("lists nothing for an installation whose access was revoked", async () => {
    revokedInstallations.mockResolvedValue(new Set([A]));
    results.installations = {
      data: [row(A, { last_seen_at: null }), row(B, { last_seen_at: null })],
      error: null,
    };
    expect(await kinds(A)).toEqual([]);
    expect(await kinds(B)).toEqual(["offline"]);
    // Only installations row level security let the user see are asked about with the service role.
    expect(revokedInstallations).toHaveBeenCalledWith([A, B]);
  });

  it("asks for the newest report and settings of each, and only the provider key's secret", async () => {
    await loadAttention();
    const on = (method: string) =>
      calls.filter((call) => call.method === method).map((call) => call.args);
    expect(on("order")).toContainEqual([
      "reported_at",
      { referencedTable: "status_reports", ascending: false },
    ]);
    expect(on("order")).toContainEqual([
      "version",
      { referencedTable: "settings_versions", ascending: false },
    ]);
    expect(on("limit")).toContainEqual([1, { referencedTable: "status_reports" }]);
    expect(on("limit")).toContainEqual([1, { referencedTable: "settings_versions" }]);
    expect(on("eq")).toEqual([
      ["sealed_secrets.kind", "provider_key"],
      ["sealed_secrets.name", "gateway"],
    ]);
    expect(String(on("select")[0][0])).not.toMatch(/ciphertext|key_hash/);
  });

  it("keeps the other installations when one's data does not read as expected", async () => {
    results.installations = {
      data: [
        row(A, { settings_versions: [{ version: 2, settings: "?" }], pods: "?", repos: 3 }),
        row(B, { last_seen_at: null }),
      ],
      error: null,
    };
    expect(await kinds(A)).toEqual([]);
    expect(await kinds(B)).toEqual(["offline"]);
  });

  it("throws when a query fails, rather than saying nothing is wrong", async () => {
    results.installations = { data: null, error: { message: "boom" } };
    await expect(loadAttention()).rejects.toThrow("Could not load what needs attention.");

    results.installations = {
      data: [row(A, { blocked_hosts: [refused], applied_version: 1 })],
      error: null,
    };
    results.settings_versions = { data: null, error: { message: "boom" } };
    await expect(loadAttention()).rejects.toThrow("Could not load what needs attention.");
  });
});
