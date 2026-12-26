import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Role, Settings, WorkspaceSettings } from "@/lib/contracts";

type Result = { data: unknown; error: unknown };
const state: { installation: Result; membership: Result; version: Result; rpc: Result } = {
  installation: { data: null, error: null },
  membership: { data: null, error: null },
  version: { data: null, error: null },
  rpc: { data: null, error: null },
};
const rpcCalls: { name: string; args: unknown }[] = [];

function builder(table: string) {
  const chain: Record<string, unknown> = {};
  for (const method of ["select", "eq"]) chain[method] = () => chain;
  chain.maybeSingle = async () => {
    if (table === "memberships") return state.membership;
    if (table === "settings_versions") return state.version;
    return state.installation;
  };
  return chain;
}
vi.mock("./admin-client", () => ({
  createAdminClient: () => ({
    from: (table: string) => builder(table),
    rpc: async (name: string, args: unknown) => {
      rpcCalls.push({ name, args });
      return state.rpc;
    },
  }),
}));

const writeAudit = vi.fn();
vi.mock("./audit", () => ({ writeAudit: (entry: unknown) => writeAudit(entry) }));

import { SettingsError, restoreSettings, saveSettings } from "./settings";

const ORG = "0b6ac2f4-3b7e-4d7c-8d2c-5a1f0e7b9c11";
const USER = "1c7bd3a5-4c8f-4e8d-9e3d-6b2a1f8c0d22";
const INSTALLATION = "2d8ce4b6-5d9a-4f9e-8f4e-7c3b2a9d1e33";

const settings: Settings = {
  models: {
    chat: [{ alias: "qwen-1.5b", ollama: "qwen2.5:1.5b" }],
    embedding: { alias: "embed", ollama: "nomic-embed-text" },
  },
  groups: [{ alias: "hr", models: ["qwen-1.5b", "embed"] }],
};

// The latest saved version before the save: same models, another group.
const previous: Settings = { ...settings, groups: [{ alias: "it", models: ["embed"] }] };

// An older version, to restore: the models of `settings` with another group.
const older: Settings = { ...settings, groups: [{ alias: "legal", models: ["qwen-1.5b"] }] };

const save = (value: unknown = settings, baseVersion: number | null = 3) =>
  saveSettings({ userId: USER, installationId: INSTALLATION, baseVersion, settings: value });

// What save_settings_version answers (one row).
const answer = (
  out_status: string,
  out_version: number | null,
  out_previous: unknown = previous,
) => ({
  data: [{ out_status, out_version, out_previous }],
  error: null,
});

async function refusal(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof SettingsError) return error.code;
    throw error;
  }
  return "no refusal";
}

beforeEach(() => {
  rpcCalls.length = 0;
  writeAudit.mockReset();
  writeAudit.mockResolvedValue(undefined);
  state.installation = { data: { org_id: ORG, name: "Server 1" }, error: null };
  state.membership = { data: { role: "admin" }, error: null };
  state.version = { data: { settings: older }, error: null };
  state.rpc = answer("saved", 4);
});

describe("workspace mode", () => {
  const backend: Role = {
    alias: "backend",
    repos: [{ url: "https://github.com/acme/api.git", access: "read" }],
    tools: ["claude-code"],
    egressHosts: ["api.anthropic.com"],
    mounts: [],
  };
  const roles: WorkspaceSettings = { roles: [backend], pods: [] };
  const olderRoles: WorkspaceSettings = { roles: [{ ...backend, tools: ["codex"] }], pods: [] };

  beforeEach(() => {
    state.installation = {
      data: { org_id: ORG, name: "Server 1", mode: "workspaces" },
      error: null,
    };
    state.version = { data: { settings: olderRoles }, error: null };
    state.rpc = answer("saved", 4, { roles: [], pods: [] });
  });

  it("saves roles and pods as the next version, with an audit entry of what changed", async () => {
    state.rpc = answer("saved", 4, olderRoles);
    await expect(save(roles)).resolves.toEqual({ version: 4 });
    expect(rpcCalls[0].args).toMatchObject({ p_settings: roles, p_base_version: 3 });
    expect(writeAudit.mock.calls[0][0]).toMatchObject({
      action: "settings.saved",
      details: {
        version: 4,
        changes: ['Role "backend" changed: tools added claude-code, removed codex'],
      },
    });
  });

  it("refuses roles that break the contract", async () => {
    expect(await refusal(save({ roles: [], pods: [] }))).toBe("invalid");
    expect(rpcCalls).toEqual([]);
  });

  it("refuses models and groups for an installation that runs pods", async () => {
    expect(await refusal(save())).toBe("other_mode");
    expect(rpcCalls).toEqual([]);
  });

  it("refuses roles for an installation that runs chat, or whose agent never said its mode", async () => {
    state.installation = { data: { org_id: ORG, name: "Server 1", mode: "chat" }, error: null };
    expect(await refusal(save(roles))).toBe("other_mode");
    state.installation = { data: { org_id: ORG, name: "Server 1", mode: null }, error: null };
    expect(await refusal(save(roles))).toBe("other_mode");
    expect(rpcCalls).toEqual([]);
  });

  it("rolls back to an older version of the roles as a new version", async () => {
    state.rpc = answer("saved", 4, roles);
    await expect(
      restoreSettings({ userId: USER, installationId: INSTALLATION, version: 2, baseVersion: 3 }),
    ).resolves.toEqual({ version: 4 });
    expect(rpcCalls[0].args).toMatchObject({ p_settings: olderRoles });
    expect(writeAudit.mock.calls[0][0]).toMatchObject({
      action: "settings.restored",
      details: {
        restored_version: 2,
        changes: ['Role "backend" changed: tools added codex, removed claude-code'],
      },
    });
  });

  it("refuses to restore a chat version on an installation that runs pods", async () => {
    state.version = { data: { settings }, error: null };
    const restore = restoreSettings({
      userId: USER,
      installationId: INSTALLATION,
      version: 2,
      baseVersion: 3,
    });
    expect(await refusal(restore)).toBe("other_mode");
    expect(rpcCalls).toEqual([]);
  });

  it("counts a previous version of the other mode as none in the audit entry", async () => {
    state.rpc = answer("saved", 4, settings);
    await save(roles);
    expect(writeAudit.mock.calls[0][0].details.changes).toEqual(['Role "backend" added']);
  });
});

describe("saveSettings", () => {
  it("saves a new version as the user and returns its number", async () => {
    await expect(save()).resolves.toEqual({ version: 4 });
    expect(rpcCalls).toEqual([
      {
        name: "save_settings_version",
        args: {
          p_installation_id: INSTALLATION,
          p_org_id: ORG,
          p_settings: settings,
          p_created_by: USER,
          p_base_version: 3,
        },
      },
    ]);
  });

  it("saves a first version when nothing was saved before", async () => {
    state.rpc = answer("saved", 1, null);
    await expect(save(settings, null)).resolves.toEqual({ version: 1 });
    expect(rpcCalls[0].args).toMatchObject({ p_base_version: null });
    expect(writeAudit.mock.calls[0][0].details.changes).toContain('Group "hr" added');
  });

  it("writes an audit entry naming the version and the changes", async () => {
    await save();
    expect(writeAudit).toHaveBeenCalledWith({
      orgId: ORG,
      actorUserId: USER,
      action: "settings.saved",
      details: {
        installation_id: INSTALLATION,
        name: "Server 1",
        version: 4,
        changes: ['Group "it" removed', 'Group "hr" added'],
      },
    });
  });

  it("refuses a user who is not a member of the organization", async () => {
    state.membership = { data: null, error: null };
    expect(await refusal(save())).toBe("forbidden");
    expect(rpcCalls).toEqual([]);
  });

  it("refuses an installation that does not exist the same way", async () => {
    state.installation = { data: null, error: null };
    expect(await refusal(save())).toBe("forbidden");
    expect(rpcCalls).toEqual([]);
  });

  it("refuses settings that break the contract", async () => {
    const broken = { ...settings, groups: [{ alias: "webui", models: ["embed"] }] };
    expect(await refusal(save(broken))).toBe("invalid");
    expect(rpcCalls).toEqual([]);
  });

  it("refuses settings with unknown fields", async () => {
    expect(await refusal(save({ ...settings, extra: true }))).toBe("invalid");
  });

  it("refuses to save when the database says nothing changed", async () => {
    state.rpc = answer("unchanged", 3, settings);
    expect(await refusal(save())).toBe("unchanged");
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it("refuses when a newer version was saved since the editor was opened", async () => {
    state.rpc = answer("conflict", 5);
    expect(await refusal(save())).toBe("conflict");
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it("refuses a base version that is not a version number", async () => {
    expect(await refusal(save(settings, 0))).toBe("invalid");
    expect(await refusal(save(settings, 1.5))).toBe("invalid");
    expect(rpcCalls).toEqual([]);
  });

  it("refuses when the database says the installation is not the organization's", async () => {
    state.rpc = answer("not_found", null, null);
    expect(await refusal(save())).toBe("forbidden");
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it("fails without a refusal message when the database answers something unexpected", async () => {
    state.rpc = { data: [{ out_status: "weird" }], error: null };
    await expect(save()).rejects.not.toBeInstanceOf(SettingsError);
    state.rpc = { data: [], error: null };
    await expect(save()).rejects.not.toBeInstanceOf(SettingsError);
  });

  it("fails without a refusal message when the database fails", async () => {
    state.rpc = { data: null, error: { message: "boom" } };
    await expect(save()).rejects.not.toBeInstanceOf(SettingsError);
  });

  it("keeps the saved version but reports a failed audit entry", async () => {
    writeAudit.mockRejectedValue(new Error("no audit"));
    expect(await refusal(save())).toBe("audit_failed");
    expect(rpcCalls).toHaveLength(1);
  });
});

describe("restoreSettings", () => {
  const restore = (version = 2, baseVersion: number | null = 3) =>
    restoreSettings({ userId: USER, installationId: INSTALLATION, version, baseVersion });

  it("saves the old settings as a NEW version on top of the one the person saw", async () => {
    state.rpc = answer("saved", 4, settings);
    await expect(restore()).resolves.toEqual({ version: 4 });
    expect(rpcCalls).toEqual([
      {
        name: "save_settings_version",
        args: {
          p_installation_id: INSTALLATION,
          p_org_id: ORG,
          p_settings: older,
          p_created_by: USER,
          p_base_version: 3,
        },
      },
    ]);
  });

  it("writes a settings.restored audit entry naming both versions and the changes", async () => {
    state.rpc = answer("saved", 4, settings);
    await restore();
    expect(writeAudit).toHaveBeenCalledWith({
      orgId: ORG,
      actorUserId: USER,
      action: "settings.restored",
      details: {
        installation_id: INSTALLATION,
        name: "Server 1",
        restored_version: 2,
        version: 4,
        changes: ['Group "hr" removed', 'Group "legal" added'],
      },
    });
  });

  it("refuses a user who is not a member, or an installation that does not exist", async () => {
    state.membership = { data: null, error: null };
    expect(await refusal(restore())).toBe("forbidden");
    state.membership = { data: { role: "admin" }, error: null };
    state.installation = { data: null, error: null };
    expect(await refusal(restore())).toBe("forbidden");
    expect(rpcCalls).toEqual([]);
  });

  it("refuses a version that does not exist", async () => {
    state.version = { data: null, error: null };
    expect(await refusal(restore(99))).toBe("version_not_found");
    expect(rpcCalls).toEqual([]);
  });

  it("refuses a version whose settings no longer match the contract", async () => {
    state.version = { data: { settings: { models: "broken" } }, error: null };
    expect(await refusal(restore())).toBe("unreadable");
    expect(rpcCalls).toEqual([]);
  });

  it("refuses a version number that is not one", async () => {
    expect(await refusal(restore(0))).toBe("invalid");
    expect(await refusal(restore(1.5))).toBe("invalid");
    expect(rpcCalls).toEqual([]);
  });

  it("refuses to restore what is already the latest, and a newer version saved meanwhile", async () => {
    state.rpc = answer("unchanged", 3, older);
    expect(await refusal(restore())).toBe("unchanged");
    state.rpc = answer("conflict", 5);
    expect(await refusal(restore())).toBe("conflict");
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it("keeps the new version but reports a failed audit entry", async () => {
    state.rpc = answer("saved", 4, settings);
    writeAudit.mockRejectedValue(new Error("no audit"));
    expect(await refusal(restore())).toBe("audit_failed");
  });

  it("fails without a refusal message when the old version cannot be read", async () => {
    state.version = { data: null, error: { message: "boom" } };
    await expect(restore()).rejects.not.toBeInstanceOf(SettingsError);
  });
});
