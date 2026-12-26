import { beforeEach, describe, expect, it, vi } from "vitest";

import { readJsonFixture } from "@/lib/render/golden.test-helper";

const INSTALLATION = "0b8f6a3e-2c1d-4f7a-9e55-3d2a1c4b6e70";
const ORG = "0b6ac2f4-3b7e-4d7c-8d2c-5a1f0e7b9c11";
const USER = "7b1f2c3d-4e5f-4a6b-8c9d-0e1f2a3b4c5d";
const PLAIN = "sk_test_0123456789abcdef";
const SEALED = (
  readJsonFixture("api/secrets-response.json") as {
    secrets: { fingerprint: string; ciphertext: string }[];
  }
).secrets[0];
// backend holds STRIPE_KEY (api.stripe.com); backend and data hold SENTRY_AUTH_TOKEN (sentry.io).
const SETTINGS = readJsonFixture("workspace/valid/application-secrets.json") as {
  roles: { alias: string; egressHosts: string[] }[];
  applicationSecrets: {
    name: string;
    placeholder: string;
    boundHosts: string[];
    roles: string[];
  }[];
};
const STRIPE = SETTINGS.applicationSecrets[0];

type Result = { data: unknown; error: unknown };
let installation: Result = { data: null, error: null };
let rpcResults: Record<string, Result> = {};
const rpcCalls: { name: string; args: Record<string, unknown> }[] = [];
const order: string[] = [];
const deletes: { table: string; filters: Record<string, unknown> }[] = [];
vi.mock("./admin-client", () => ({
  createAdminClient: () => ({
    from: (table: string) => {
      const chain: Record<string, unknown> = {};
      chain.select = () => chain;
      chain.eq = () => chain;
      chain.maybeSingle = async () => installation;
      chain.delete = () => {
        const filters: Record<string, unknown> = {};
        const deleting = {
          eq: (column: string, value: unknown) => {
            filters[column] = value;
            return deleting;
          },
          then: (resolve: (result: Result) => void) => {
            deletes.push({ table, filters });
            order.push(`delete ${table}`);
            resolve({ data: null, error: null });
          },
        };
        return deleting;
      };
      return chain;
    },
    rpc: async (name: string, args: Record<string, unknown>) => {
      rpcCalls.push({ name, args });
      order.push(name);
      return rpcResults[name] ?? { data: null, error: null };
    },
  }),
}));

const canManageOrg = vi.fn();
vi.mock("./manage-access", () => ({ canManageOrg: (...args: unknown[]) => canManageOrg(...args) }));

const latest = vi.fn();
vi.mock("./agent-settings", () => ({ getLatestSettings: (id: string) => latest(id) }));

const saveSettings = vi.fn();
vi.mock("./settings", async () => {
  const actual = await vi.importActual<typeof import("./settings")>("./settings");
  return {
    SettingsError: actual.SettingsError,
    saveSettings: (input: unknown) => {
      order.push("save_settings");
      return saveSettings(input);
    },
  };
});

const writeAudit = vi.fn();
vi.mock("./audit", () => ({ writeAudit: (...args: unknown[]) => writeAudit(...args) }));

import {
  ApplicationSecretError,
  removeApplicationSecret,
  saveApplicationSecret,
} from "./application-secrets";
import { SettingsError } from "./settings";

const sealed = {
  name: "STRIPE_KEY",
  version: 3,
  fingerprint: SEALED.fingerprint,
  boundHosts: ["api.stripe.com"],
  ciphertext: SEALED.ciphertext,
};
const NEW = {
  name: "MAPS_KEY",
  placeholder: "podded_placeholder_m2n3o4p5k3q7wz2n5x4m6pa2hb7ve5ty",
  boundHosts: ["api.stripe.com"],
  roles: ["backend"],
};
const withNew = { ...SETTINGS, applicationSecrets: [...SETTINGS.applicationSecrets, NEW] };

const save = (settings: unknown = SETTINGS, patch: Record<string, unknown> = {}) =>
  saveApplicationSecret({
    userId: USER,
    installationId: INSTALLATION,
    baseVersion: 4,
    settings,
    sealed: { ...sealed, ...patch },
  });
const remove = (name = "STRIPE_KEY") =>
  removeApplicationSecret({ userId: USER, installationId: INSTALLATION, name });

const reportedFromMachine = [
  {
    kind: "application_secret",
    name: "STRIPE_KEY",
    source: "machine",
    version: null,
    state: "applied",
  },
];

beforeEach(() => {
  installation = {
    data: { org_id: ORG, name: "Server 1", mode: "workspaces", secrets: null },
    error: null,
  };
  rpcResults = {
    save_sealed_secret: { data: "saved", error: null },
    remove_sealed_secret: { data: true, error: null },
  };
  rpcCalls.length = 0;
  order.length = 0;
  deletes.length = 0;
  canManageOrg.mockReset().mockResolvedValue(true);
  latest.mockReset().mockResolvedValue({ version: 4, settings: SETTINGS });
  saveSettings.mockReset().mockResolvedValue({ version: 5 });
  writeAudit.mockReset().mockResolvedValue(undefined);
});

describe("saveApplicationSecret", () => {
  it("replaces a value without a new settings version: ciphertext and its bound hosts only", async () => {
    expect(await save()).toEqual({ settingsVersion: null });
    expect(saveSettings).not.toHaveBeenCalled();
    expect(rpcCalls).toEqual([
      {
        name: "save_sealed_secret",
        args: {
          p_installation_id: INSTALLATION,
          p_kind: "application_secret",
          p_name: "STRIPE_KEY",
          p_version: 3,
          p_ciphertext: SEALED.ciphertext,
          p_fingerprint: SEALED.fingerprint,
          p_destination: null,
          p_bound_hosts: ["api.stripe.com"],
          p_user_id: USER,
        },
      },
    ]);
    expect(writeAudit).toHaveBeenCalledWith({
      orgId: ORG,
      actorUserId: USER,
      action: "application_secret.saved",
      details: {
        installation_id: INSTALLATION,
        name: "Server 1",
        secret: "STRIPE_KEY",
        version: 3,
        fingerprint: SEALED.fingerprint,
        bound_hosts: ["api.stripe.com"],
        added: false,
      },
    });
  });

  it("adds a secret: its settings first, through the usual save, then its value", async () => {
    expect(await save(withNew, { name: "MAPS_KEY", version: 1 })).toEqual({ settingsVersion: 5 });
    expect(saveSettings).toHaveBeenCalledWith({
      userId: USER,
      installationId: INSTALLATION,
      baseVersion: 4,
      settings: withNew,
    });
    expect(order).toEqual(["save_settings", "save_sealed_secret"]);
    // The audit log tells an added secret from a replaced value; never the value.
    expect(writeAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "application_secret.saved",
        details: expect.objectContaining({ secret: "MAPS_KEY", version: 1, added: true }),
      }),
    );
    expect(JSON.stringify(writeAudit.mock.calls)).not.toContain(SEALED.ciphertext);
  });

  it("refuses a plain value, in whatever field it comes, before anything is saved", async () => {
    for (const patch of [
      { value: PLAIN },
      { ciphertext: PLAIN },
      { fingerprint: PLAIN },
      { boundHosts: [PLAIN] },
    ]) {
      await expect(save(withNew, patch)).rejects.toThrow(ApplicationSecretError);
    }
    expect(rpcCalls).toEqual([]);
    expect(saveSettings).not.toHaveBeenCalled();
  });

  it("refuses a value sealed for other hosts than the settings bind it to", async () => {
    await expect(
      save(SETTINGS, { boundHosts: ["api.stripe.com", "files.stripe.com"] }),
    ).rejects.toMatchObject({ code: "bound_hosts_differ" });
    await expect(save(SETTINGS, { name: "MAPS_KEY" })).rejects.toMatchObject({
      code: "bound_hosts_differ",
    });
    expect(rpcCalls).toEqual([]);
  });

  it("keeps the placeholder of a secret whose value is replaced", async () => {
    const changed = {
      ...SETTINGS,
      applicationSecrets: [
        { ...STRIPE, placeholder: NEW.placeholder },
        SETTINGS.applicationSecrets[1],
      ],
    };
    await expect(save(changed)).rejects.toMatchObject({ code: "placeholder_changed" });
    expect(saveSettings).not.toHaveBeenCalled();
  });

  it("refuses while the machine's own value is set, which wins over one saved here", async () => {
    installation = {
      data: { ...(installation.data as object), secrets: reportedFromMachine },
      error: null,
    };
    await expect(save()).rejects.toMatchObject({ code: "set_on_machine" });
    expect(rpcCalls).toEqual([]);
  });

  it("refuses someone who may not manage the installation, and an installation in chat mode", async () => {
    canManageOrg.mockResolvedValue(false);
    await expect(save()).rejects.toMatchObject({ code: "forbidden" });
    canManageOrg.mockResolvedValue(true);
    installation = { data: { org_id: ORG, name: "Server 1", mode: "chat" }, error: null };
    await expect(save()).rejects.toMatchObject({ code: "not_workspaces" });
    expect(rpcCalls).toEqual([]);
  });

  it("says what the database refused, and that the settings were saved when they were", async () => {
    for (const refusal of ["changed", "key_changed", "key_pending"]) {
      rpcResults.save_sealed_secret = { data: refusal, error: null };
      await expect(save()).rejects.toMatchObject({ code: refusal, settingsVersion: null });
      const added = save(withNew, { name: "MAPS_KEY", version: 1 });
      await expect(added).rejects.toMatchObject({ code: refusal, settingsVersion: 5 });
      await expect(save(withNew, { name: "MAPS_KEY", version: 1 })).rejects.toThrow(
        /^The settings were saved as version 5, but the value was not: /,
      );
    }
  });

  it("passes on a refused settings save, and seals nothing", async () => {
    saveSettings.mockRejectedValue(new SettingsError("conflict"));
    await expect(save(withNew, { name: "MAPS_KEY", version: 1 })).rejects.toBeInstanceOf(
      SettingsError,
    );
    expect(rpcCalls).toEqual([]);
  });
});

describe("removeApplicationSecret", () => {
  it("removes the value, then the secret from the settings, and records who did it", async () => {
    await remove();
    expect(order).toEqual(["remove_sealed_secret", "save_settings"]);
    // Which pods used it, and when, stays on record for an auditor (#302).
    expect(deletes).toEqual([]);
    expect(rpcCalls[0].args).toEqual({
      p_installation_id: INSTALLATION,
      p_kind: "application_secret",
      p_name: "STRIPE_KEY",
      p_user_id: USER,
    });
    expect(saveSettings).toHaveBeenCalledWith({
      userId: USER,
      installationId: INSTALLATION,
      baseVersion: 4,
      settings: { ...SETTINGS, applicationSecrets: [SETTINGS.applicationSecrets[1]] },
    });
    expect(writeAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "application_secret.removed",
        details: { installation_id: INSTALLATION, name: "Server 1", secret: "STRIPE_KEY" },
      }),
    );
  });

  it("leaves a secret set on the machine alone", async () => {
    installation = {
      data: { ...(installation.data as object), secrets: reportedFromMachine },
      error: null,
    };
    await expect(remove()).rejects.toMatchObject({ code: "set_on_machine" });
    expect(rpcCalls).toEqual([]);
    expect(saveSettings).not.toHaveBeenCalled();
  });

  it("removes a value the settings no longer name without a new version", async () => {
    await remove("OLD_TOKEN");
    expect(order).toEqual(["remove_sealed_secret"]);
  });
});
