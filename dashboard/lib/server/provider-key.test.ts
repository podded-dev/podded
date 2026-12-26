import { beforeEach, describe, expect, it, vi } from "vitest";

import { readJsonFixture } from "@/lib/render/golden.test-helper";

const INSTALLATION = "0b8f6a3e-2c1d-4f7a-9e55-3d2a1c4b6e70";
const ORG = "0b6ac2f4-3b7e-4d7c-8d2c-5a1f0e7b9c11";
const USER = "7b1f2c3d-4e5f-4a6b-8c9d-0e1f2a3b4c5d";
const PLAIN_KEY = "tok-0123456789abcdef0123456789abcdef";
const SEALED = (
  readJsonFixture("api/secrets-response.json") as {
    secrets: { fingerprint: string; ciphertext: string }[];
  }
).secrets[0];

type Result = { data: unknown; error: unknown };
let installation: Result = { data: null, error: null };
let rpcResult: Result = { data: "saved", error: null };
const rpcCalls: { name: string; args: Record<string, unknown> }[] = [];
vi.mock("./admin-client", () => ({
  createAdminClient: () => ({
    from: () => {
      const chain: Record<string, unknown> = {};
      chain.select = () => chain;
      chain.eq = () => chain;
      chain.maybeSingle = async () => installation;
      return chain;
    },
    rpc: async (name: string, args: Record<string, unknown>) => {
      rpcCalls.push({ name, args });
      return rpcResult;
    },
  }),
}));

const canManageOrg = vi.fn();
vi.mock("./manage-access", () => ({ canManageOrg: (...args: unknown[]) => canManageOrg(...args) }));

const latest = vi.fn();
vi.mock("./agent-settings", () => ({ getLatestSettings: (id: string) => latest(id) }));

const clearLegacy = vi.fn();
const hasLegacy = vi.fn();
vi.mock("./credentials", () => ({
  clearGatewayProviderKey: (...args: unknown[]) => clearLegacy(...args),
  hasGatewayProviderKey: (...args: unknown[]) => hasLegacy(...args),
}));

const writeAudit = vi.fn();
vi.mock("./audit", () => ({ writeAudit: (...args: unknown[]) => writeAudit(...args) }));

import {
  hasLegacyProviderKey,
  ProviderKeyError,
  removeProviderKey,
  saveProviderKey,
} from "./provider-key";

const GATEWAY = {
  baseUrl: "https://api.together.xyz/v1",
  models: [{ alias: "qwen3-coder", model: "Qwen/Qwen3-Coder-480B-A35B-Instruct" }],
};
const WORKSPACE = {
  roles: [{ alias: "backend", repos: [], tools: ["codex"], egressHosts: [], mounts: [] }],
  pods: [],
};
const sealed = {
  version: 3,
  fingerprint: SEALED.fingerprint,
  destination: "api.together.xyz",
  ciphertext: SEALED.ciphertext,
};
const save = (patch: Record<string, unknown> = {}) =>
  saveProviderKey({ userId: USER, installationId: INSTALLATION, sealed: { ...sealed, ...patch } });

beforeEach(() => {
  installation = { data: { org_id: ORG, name: "Server 1", mode: "workspaces" }, error: null };
  rpcResult = { data: "saved", error: null };
  rpcCalls.length = 0;
  canManageOrg.mockReset().mockResolvedValue(true);
  latest
    .mockReset()
    .mockResolvedValue({ version: 4, settings: { ...WORKSPACE, gateway: GATEWAY } });
  clearLegacy.mockReset().mockResolvedValue(undefined);
  hasLegacy.mockReset().mockResolvedValue(false);
  writeAudit.mockReset().mockResolvedValue(undefined);
});

describe("saveProviderKey", () => {
  it("stores the ciphertext the browser sealed, with what the page shows, and records who did it", async () => {
    await save();
    expect(rpcCalls).toEqual([
      {
        name: "save_sealed_secret",
        args: {
          p_installation_id: INSTALLATION,
          p_kind: "provider_key",
          p_name: "gateway",
          p_version: 3,
          p_ciphertext: SEALED.ciphertext,
          p_fingerprint: SEALED.fingerprint,
          p_destination: "api.together.xyz",
          p_user_id: USER,
        },
      },
    ]);
    expect(writeAudit).toHaveBeenCalledWith({
      orgId: ORG,
      actorUserId: USER,
      action: "gateway.key_saved",
      details: {
        installation_id: INSTALLATION,
        name: "Server 1",
        version: 3,
        fingerprint: SEALED.fingerprint,
      },
    });
  });

  it("refuses a plain key, in whatever field it comes", async () => {
    for (const patch of [
      { ciphertext: PLAIN_KEY },
      { value: PLAIN_KEY },
      { providerKey: PLAIN_KEY },
    ]) {
      await expect(save(patch)).rejects.toThrow(ProviderKeyError);
    }
    expect(rpcCalls).toEqual([]);
  });

  it("refuses someone who may not manage the installation, and stores nothing", async () => {
    canManageOrg.mockResolvedValue(false);
    await expect(save()).rejects.toThrow("You are not allowed to do that.");
    expect(rpcCalls).toEqual([]);
  });

  it("refuses an installation that does not exist like one of another organization", async () => {
    installation = { data: null, error: null };
    await expect(save()).rejects.toThrow("You are not allowed to do that.");
  });

  it("refuses a chat installation, which has no gateway", async () => {
    installation = { data: { org_id: ORG, name: "Server 1", mode: "chat" }, error: null };
    await expect(save()).rejects.toThrow("Only an installation in workspace mode");
    expect(rpcCalls).toEqual([]);
  });

  it("refuses a key while the settings configure no gateway", async () => {
    latest.mockResolvedValue({ version: 4, settings: WORKSPACE });
    await expect(save()).rejects.toThrow("Set up the model gateway first.");
    expect(rpcCalls).toEqual([]);
  });

  it("refuses a key sealed for another destination than the gateway's address", async () => {
    latest.mockResolvedValue({
      version: 5,
      settings: { ...WORKSPACE, gateway: { ...GATEWAY, baseUrl: "https://api.fireworks.ai/v1" } },
    });
    await expect(save()).rejects.toThrow("The gateway's address changed");
    expect(rpcCalls).toEqual([]);
  });

  it.each([
    ["changed", "changed meanwhile"],
    ["key_changed", "The machine key changed"],
    ["key_pending", "A new machine key waits for a decision"],
  ])("says why the database refused it (%s), and records nothing", async (answer, message) => {
    rpcResult = { data: answer, error: null };
    await expect(save()).rejects.toThrow(message);
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it("says the key was saved when only the audit log failed, so nobody seals it again", async () => {
    writeAudit.mockRejectedValue(new Error("audit down"));
    await expect(save()).rejects.toThrow("saved, but it could not be recorded in the audit log");
  });

  it("refuses ids that are not ones, like an installation that does not exist", async () => {
    await expect(
      saveProviderKey({ userId: "me", installationId: INSTALLATION, sealed }),
    ).rejects.toThrow("You are not allowed to do that.");
    await expect(removeProviderKey({ userId: USER, installationId: "../other" })).rejects.toThrow(
      "You are not allowed to do that.",
    );
    expect(rpcCalls).toEqual([]);
  });

  it("throws our failure, not a refusal, when the database cannot be reached", async () => {
    rpcResult = { data: null, error: { message: "db down" } };
    await expect(save()).rejects.toSatisfy((error) => !(error instanceof ProviderKeyError));
  });
});

describe("removeProviderKey", () => {
  it("removes the sealed key and the one saved before keys were sealed, and records it", async () => {
    rpcResult = { data: true, error: null };
    await removeProviderKey({ userId: USER, installationId: INSTALLATION });
    expect(rpcCalls).toEqual([
      {
        name: "remove_sealed_secret",
        args: {
          p_installation_id: INSTALLATION,
          p_kind: "provider_key",
          p_name: "gateway",
          p_user_id: USER,
        },
      },
    ]);
    expect(clearLegacy).toHaveBeenCalledWith(INSTALLATION);
    expect(writeAudit).toHaveBeenCalledWith({
      orgId: ORG,
      actorUserId: USER,
      action: "gateway.key_removed",
      details: { installation_id: INSTALLATION, name: "Server 1" },
    });
  });

  it("refuses someone who may not manage the installation, and removes nothing", async () => {
    canManageOrg.mockResolvedValue(false);
    await expect(removeProviderKey({ userId: USER, installationId: INSTALLATION })).rejects.toThrow(
      "You are not allowed to do that.",
    );
    expect(rpcCalls).toEqual([]);
    expect(clearLegacy).not.toHaveBeenCalled();
  });
});

describe("a key set on the machine (#289)", () => {
  beforeEach(() => {
    installation = {
      data: {
        org_id: ORG,
        name: "Server 1",
        mode: "workspaces",
        secrets: [
          {
            kind: "provider_key",
            name: "gateway",
            source: "machine",
            version: null,
            state: "applied",
          },
        ],
      },
      error: null,
    };
  });

  it("cannot be replaced from here: nothing is stored", async () => {
    await expect(save()).rejects.toThrow("The key is set on the machine");
    expect(rpcCalls).toEqual([]);
  });

  it("leaves the key saved here removable: removing it never touches the machine's", async () => {
    rpcResult = { data: true, error: null };
    await removeProviderKey({ userId: USER, installationId: INSTALLATION });
    expect(rpcCalls.map((call) => call.name)).toEqual(["remove_sealed_secret"]);
  });
});

describe("hasLegacyProviderKey", () => {
  it("says whether a key saved before keys were sealed is still stored, for an owner or admin", async () => {
    hasLegacy.mockResolvedValue(true);
    await expect(
      hasLegacyProviderKey({ userId: USER, installationId: INSTALLATION }),
    ).resolves.toBe(true);
    canManageOrg.mockResolvedValue(false);
    await expect(
      hasLegacyProviderKey({ userId: USER, installationId: INSTALLATION }),
    ).rejects.toThrow("You are not allowed to do that.");
  });
});
