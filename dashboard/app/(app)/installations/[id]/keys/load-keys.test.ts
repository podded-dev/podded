import { beforeEach, describe, expect, it, vi } from "vitest";

type Result = { data: unknown; error: unknown };
const state: {
  installation: Result;
  machineKeys: Result;
  providerKey: Result;
  applicationSecrets: Result;
  secretUses: Result;
  calls: [string, unknown[]][];
} = {
  installation: { data: null, error: null },
  machineKeys: { data: [], error: null },
  providerKey: { data: null, error: null },
  applicationSecrets: { data: [], error: null },
  secretUses: { data: [], error: null },
  calls: [],
};

function builder(table: string) {
  const chain: Record<string, unknown> = {};
  for (const method of ["select", "eq", "order", "limit"]) {
    chain[method] = (...args: unknown[]) => {
      state.calls.push([`${table}.${method}`, args]);
      return chain;
    };
  }
  chain.maybeSingle = async () =>
    table === "sealed_secrets" ? state.providerKey : state.installation;
  chain.then = (resolve: (value: Result) => unknown) =>
    resolve(
      table === "sealed_secrets"
        ? state.applicationSecrets
        : table === "application_secret_use"
          ? state.secretUses
          : state.machineKeys,
    );
  return chain;
}
vi.mock("@/lib/supabase/server", () => ({
  createServerSupabase: async () => ({ from: (table: string) => builder(table) }),
}));

const getAuthorEmails = vi.fn();
vi.mock("@/lib/server/author-emails", () => ({
  getAuthorEmails: (...args: unknown[]) => getAuthorEmails(...args),
}));

const hasLegacy = vi.fn();
vi.mock("@/lib/server/provider-key", () => ({
  hasLegacyProviderKey: (...args: unknown[]) => hasLegacy(...args),
}));

import { loadKeysPage, loadProviderKey } from "./load-keys";

const INSTALLATION = "2d8ce4b6-5d9a-4f9e-8f4e-7c3b2a9d1e33";
const ORG = "0b6ac2f4-3b7e-4d7c-8d2c-5a1f0e7b9c11";
const USER = "7b1f2c3d-4e5f-4a6b-8c9d-0e1f2a3b4c5d";
const API = "https://github.com/acme/api.git";
const KEY =
  "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl podded";
const SEEN = "2026-12-17T09:00:00+00:00";
const ONE = {
  recipient: "age17skzq8ksmgm688agygthln8657rsne7m3cn8dau4gmnaxy4ytuzq6mvg9a",
  fingerprint: "1621 f426 e5da ea78 8939 9243 1d76 9033",
};
const TWO = {
  recipient: "age1vgeer9f7gneyklx8hwhxrq3fxurcg5zhm4nzxrvt6ct54xdhy55sjjyp0x",
  fingerprint: "54fa 1757 4a45 eec0 713a ade2 33ce e992",
};

/** A row of machine_keys: pending, or confirmed by `confirmedBy`. */
const machineKeyRow = (key: typeof ONE, confirmedBy: string | null = null) => ({
  ...key,
  reported_at: SEEN,
  last_reported_at: SEEN,
  confirmed_at: confirmedBy ? SEEN : null,
  confirmed_by: confirmedBy,
  superseded_at: null,
  dismissed_at: null,
});

beforeEach(() => {
  state.installation = {
    data: {
      org_id: ORG,
      repos: [{ url: API, key_present: true, public_key: KEY, access: "unauthorized" }],
      last_seen_at: SEEN,
      secrets: null,
      secrets_reported_at: null,
    },
    error: null,
  };
  state.machineKeys = { data: [], error: null };
  state.providerKey = { data: null, error: null };
  state.applicationSecrets = { data: [], error: null };
  state.secretUses = { data: [], error: null };
  state.calls = [];
  getAuthorEmails.mockReset().mockResolvedValue(new Map());
  hasLegacy.mockReset().mockResolvedValue(true);
});

describe("loadKeysPage", () => {
  it("returns the repositories the machine reported and when it last reported", async () => {
    await expect(loadKeysPage(INSTALLATION)).resolves.toEqual({
      repos: [{ url: API, key_present: true, public_key: KEY, access: "unauthorized" }],
      lastSeenAt: SEEN,
      machineKeys: [],
      machineKeyConfirmedBy: null,
      providerKey: null,
      reportedSecrets: null,
      applicationSecrets: [],
      secretUses: [],
    });
  });

  it("treats an unreadable stored value as not reported yet, not as an error", async () => {
    state.installation = {
      data: { org_id: ORG, repos: [{ url: API, key_present: "yes" }], last_seen_at: SEEN },
      error: null,
    };
    await expect(loadKeysPage(INSTALLATION)).resolves.toMatchObject({
      repos: null,
      lastSeenAt: SEEN,
    });
  });

  it("is not reported for a machine that never reported", async () => {
    state.installation = { data: { org_id: ORG, repos: null, last_seen_at: null }, error: null };
    await expect(loadKeysPage(INSTALLATION)).resolves.toEqual({
      repos: null,
      lastSeenAt: null,
      machineKeys: [],
      machineKeyConfirmedBy: null,
      providerKey: null,
      reportedSecrets: null,
      applicationSecrets: [],
      secretUses: [],
    });
  });

  it("reads each application secret's last use by pod, as kept for this installation (#302)", async () => {
    state.secretUses = {
      data: [{ name: "STRIPE_KEY", pod_id: "alice-backend", last_used: SEEN }],
      error: null,
    };
    const page = await loadKeysPage(INSTALLATION);
    expect(page.secretUses).toEqual([{ name: "STRIPE_KEY", pod: "alice-backend", lastUsed: SEEN }]);
    expect(state.calls).toContainEqual([
      "application_secret_use.eq",
      ["installation_id", INSTALLATION],
    ]);
    state.secretUses = { data: null, error: { message: "boom" } };
    await expect(loadKeysPage(INSTALLATION)).rejects.toThrow("Could not load the keys.");
  });

  it("reads the installation's machine keys, newest first, and at most 100", async () => {
    state.machineKeys = { data: [machineKeyRow(TWO), machineKeyRow(ONE, USER)], error: null };
    const page = await loadKeysPage(INSTALLATION);
    expect(page.machineKeys.map((key) => [key.recipient, key.state])).toEqual([
      [TWO.recipient, "pending"],
      [ONE.recipient, "confirmed"],
    ]);
    const calls = state.calls.filter(([name]) => name.startsWith("machine_keys."));
    expect(calls).toEqual(
      expect.arrayContaining([
        ["machine_keys.eq", ["installation_id", INSTALLATION]],
        ["machine_keys.order", ["reported_at", { ascending: false }]],
        ["machine_keys.limit", [100]],
      ]),
    );
  });

  it("returns the email of whoever confirmed the confirmed key", async () => {
    state.machineKeys = { data: [machineKeyRow(ONE, USER)], error: null };
    getAuthorEmails.mockResolvedValue(new Map([[USER, "ana@example.com"]]));
    await expect(loadKeysPage(INSTALLATION)).resolves.toMatchObject({
      machineKeyConfirmedBy: "ana@example.com",
    });
    expect(getAuthorEmails).toHaveBeenCalledWith(ORG, [USER]);
  });

  it("looks up nobody while nothing is confirmed, and no email for someone no longer a member", async () => {
    state.machineKeys = { data: [machineKeyRow(ONE)], error: null };
    await expect(loadKeysPage(INSTALLATION)).resolves.toMatchObject({
      machineKeyConfirmedBy: null,
    });
    expect(getAuthorEmails).not.toHaveBeenCalled();

    state.machineKeys = { data: [machineKeyRow(ONE, USER)], error: null };
    await expect(loadKeysPage(INSTALLATION)).resolves.toMatchObject({
      machineKeyConfirmedBy: null,
    });
  });

  it("reads the provider key as stored, never its ciphertext, and what the machine reported", async () => {
    const applied = [{ kind: "provider_key", name: "gateway", version: 3, state: "applied" }];
    state.installation = {
      data: {
        org_id: ORG,
        repos: null,
        last_seen_at: SEEN,
        secrets: applied,
        secrets_reported_at: SEEN,
      },
      error: null,
    };
    state.providerKey = {
      data: {
        version: 3,
        fingerprint: ONE.fingerprint,
        destination: "api.together.xyz",
        saved_at: SEEN,
        removed_at: null,
      },
      error: null,
    };
    await expect(loadKeysPage(INSTALLATION)).resolves.toMatchObject({
      providerKey: {
        version: 3,
        fingerprint: ONE.fingerprint,
        destination: "api.together.xyz",
        savedAt: SEEN,
        removedAt: null,
      },
      reportedSecrets: { secrets: applied, at: SEEN },
    });
    const calls = state.calls.filter(([name]) => name.startsWith("sealed_secrets."));
    expect(calls).toEqual(
      expect.arrayContaining([
        ["sealed_secrets.select", ["version, fingerprint, destination, saved_at, removed_at"]],
        ["sealed_secrets.eq", ["installation_id", INSTALLATION]],
        ["sealed_secrets.eq", ["kind", "provider_key"]],
        ["sealed_secrets.eq", ["name", "gateway"]],
      ]),
    );
  });

  it("reads the application secrets' values as stored, never their ciphertext (#301)", async () => {
    state.installation = { data: { org_id: ORG, repos: null, last_seen_at: SEEN }, error: null };
    const row = {
      name: "STRIPE_KEY",
      version: 2,
      fingerprint: ONE.fingerprint,
      bound_hosts: ["api.stripe.com"],
      saved_at: SEEN,
      removed_at: null,
    };
    state.applicationSecrets = { data: [row], error: null };
    await expect(loadKeysPage(INSTALLATION)).resolves.toMatchObject({
      applicationSecrets: [
        {
          name: "STRIPE_KEY",
          version: 2,
          fingerprint: ONE.fingerprint,
          boundHosts: ["api.stripe.com"],
          savedAt: SEEN,
          removedAt: null,
        },
      ],
    });
    expect(state.calls).toEqual(
      expect.arrayContaining([
        [
          "sealed_secrets.select",
          ["name, version, fingerprint, bound_hosts, saved_at, removed_at"],
        ],
        ["sealed_secrets.eq", ["kind", "application_secret"]],
      ]),
    );
    state.applicationSecrets = { data: null, error: { message: "boom" } };
    await expect(loadKeysPage(INSTALLATION)).rejects.toThrow("Could not load the keys.");
  });

  it("throws when a query fails", async () => {
    state.installation = { data: null, error: { message: "boom" } };
    await expect(loadKeysPage(INSTALLATION)).rejects.toThrow("Could not load the keys.");
    state.installation = { data: { org_id: ORG, repos: null, last_seen_at: SEEN }, error: null };
    state.machineKeys = { data: null, error: { message: "boom" } };
    await expect(loadKeysPage(INSTALLATION)).rejects.toThrow("Could not load the keys.");
    state.machineKeys = { data: [], error: null };
    state.providerKey = { data: null, error: { message: "boom" } };
    await expect(loadKeysPage(INSTALLATION)).rejects.toThrow("Could not load the keys.");
  });
});

describe("loadProviderKey", () => {
  const GATEWAY_SETTINGS = {
    roles: [],
    pods: [],
    gateway: { baseUrl: "https://api.together.xyz/v1", models: [{ alias: "m", model: "m" }] },
  };

  it("tells an owner or admin about a key saved before keys were sealed, and offers to remove it", async () => {
    const loaded = await loadProviderKey({
      installationId: INSTALLATION,
      userId: USER,
      settings: GATEWAY_SETTINGS,
      canManage: true,
    });
    expect(hasLegacy).toHaveBeenCalledWith({ userId: USER, installationId: INSTALLATION });
    expect(loaded.view.status).toEqual({ status: "enter-again", reason: "not-sealed" });
    expect(loaded.removable).toBe(true);
  });

  it("asks nothing it may not for someone who cannot manage the installation", async () => {
    const loaded = await loadProviderKey({
      installationId: INSTALLATION,
      userId: USER,
      settings: GATEWAY_SETTINGS,
      canManage: false,
    });
    expect(hasLegacy).not.toHaveBeenCalled();
    expect(loaded.view.status).toEqual({ status: "none" });
  });

  it("has no gateway to seal for without one in the settings", async () => {
    const loaded = await loadProviderKey({
      installationId: INSTALLATION,
      userId: USER,
      settings: null,
      canManage: true,
    });
    expect(loaded.view.status).toEqual({ status: "no-gateway" });
  });
});
