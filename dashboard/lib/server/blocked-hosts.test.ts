import { beforeEach, describe, expect, it, vi } from "vitest";

const INSTALLATION = "2d8ce4b6-5d9a-4f9e-8f4e-7c3b2a9d1e33";
const ORG = "0b6ac2f4-3b7e-4d7c-8d2c-5a1f0e7b9c11";
const USER = "7b1f2c3d-4e5f-4a6b-8c9d-0e1f2a3b4c5d";

type Result = { data: unknown; error: unknown };
let installation: Result = { data: null, error: null };
let dismissed: Result = { data: null, error: null };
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
      return dismissed;
    },
  }),
}));

const canManageOrg = vi.fn();
vi.mock("./manage-access", () => ({ canManageOrg: (...args: unknown[]) => canManageOrg(...args) }));

const writeAudit = vi.fn();
vi.mock("./audit", () => ({ writeAudit: (...args: unknown[]) => writeAudit(...args) }));

import { BlockedHostError, dismissBlockedHost, followRenamedRole } from "./blocked-hosts";

const args = {
  userId: USER,
  installationId: INSTALLATION,
  role: "backend",
  host: "crates.io",
  through: "2026-12-20T09:30:00Z",
};

beforeEach(() => {
  installation = { data: { org_id: ORG, name: "Server 1", mode: "workspaces" }, error: null };
  dismissed = { data: null, error: null };
  rpcCalls.length = 0;
  canManageOrg.mockReset().mockResolvedValue(true);
  writeAudit.mockReset().mockResolvedValue(undefined);
});

describe("dismissBlockedHost", () => {
  it("hides the host for the role through the time the page showed, and records who did it", async () => {
    await dismissBlockedHost(args);
    expect(rpcCalls).toEqual([
      {
        name: "dismiss_blocked_host",
        args: {
          p_installation_id: INSTALLATION,
          p_role: "backend",
          p_host: "crates.io",
          p_through: "2026-12-20T09:30:00Z",
          p_user_id: USER,
        },
      },
    ]);
    expect(writeAudit).toHaveBeenCalledWith({
      orgId: ORG,
      actorUserId: USER,
      action: "blocked_host.dismissed",
      details: {
        installation_id: INSTALLATION,
        name: "Server 1",
        role: "backend",
        host: "crates.io",
      },
    });
  });

  it("refuses someone who may not manage the installation, and an unknown one the same way", async () => {
    canManageOrg.mockResolvedValue(false);
    await expect(dismissBlockedHost(args)).rejects.toThrow("You are not allowed to do that.");
    canManageOrg.mockResolvedValue(true);
    installation = { data: null, error: null };
    await expect(dismissBlockedHost(args)).rejects.toThrow("You are not allowed to do that.");
    expect(rpcCalls).toEqual([]);
  });

  it.each([
    ["a host that is not a host name", { host: "crates.io:443" }],
    ["a role that is not an alias", { role: "Back End" }],
    ["a time that is not one", { through: "yesterday" }],
  ])("refuses %s before anything is read", async (_what, change) => {
    await expect(dismissBlockedHost({ ...args, ...change })).rejects.toThrow(BlockedHostError);
    expect(canManageOrg).not.toHaveBeenCalled();
    expect(rpcCalls).toEqual([]);
  });

  it("refuses a chat installation: it has no roles", async () => {
    installation = { data: { org_id: ORG, name: "Chat", mode: "chat" }, error: null };
    await expect(dismissBlockedHost(args)).rejects.toThrow(BlockedHostError);
    expect(rpcCalls).toEqual([]);
  });
});

describe("followRenamedRole", () => {
  const renamed = { userId: USER, installationId: INSTALLATION, from: "backend", to: "api" };

  it("moves the role's dismissals to its new name", async () => {
    await followRenamedRole(renamed);
    expect(rpcCalls).toEqual([
      {
        name: "rename_blocked_host_dismissals",
        args: { p_installation_id: INSTALLATION, p_from: "backend", p_to: "api" },
      },
    ]);
  });

  it("refuses someone who may not manage the installation, and a name that is not an alias", async () => {
    await expect(followRenamedRole({ ...renamed, to: "Api!" })).rejects.toThrow(BlockedHostError);
    canManageOrg.mockResolvedValue(false);
    await expect(followRenamedRole(renamed)).rejects.toThrow("You are not allowed to do that.");
    expect(rpcCalls).toEqual([]);
  });
});
