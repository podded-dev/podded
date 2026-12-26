import { beforeEach, describe, expect, it, vi } from "vitest";

import { readJsonFixture } from "@/lib/render/golden.test-helper";

const INSTALLATION = "2d8ce4b6-5d9a-4f9e-8f4e-7c3b2a9d1e33";
const ORG = "0b6ac2f4-3b7e-4d7c-8d2c-5a1f0e7b9c11";
const USER = "7b1f2c3d-4e5f-4a6b-8c9d-0e1f2a3b4c5d";
const RECIPIENT = "age17skzq8ksmgm688agygthln8657rsne7m3cn8dau4gmnaxy4ytuzq6mvg9a";

type Result = { data: unknown; error: unknown };
let installation: Result = { data: null, error: null };
let confirmed: Result = { data: true, error: null };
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
      return confirmed;
    },
  }),
}));

const canManageOrg = vi.fn();
vi.mock("./manage-access", () => ({ canManageOrg: (...args: unknown[]) => canManageOrg(...args) }));

const writeAudit = vi.fn();
vi.mock("./audit", () => ({ writeAudit: (...args: unknown[]) => writeAudit(...args) }));

import {
  confirmMachineKey,
  dismissMachineKey,
  MachineKeyError,
  machineKeyFingerprint,
} from "./machine-key";

beforeEach(() => {
  installation = { data: { org_id: ORG, name: "Server 1", mode: "workspaces" }, error: null };
  confirmed = { data: true, error: null };
  rpcCalls.length = 0;
  canManageOrg.mockReset().mockResolvedValue(true);
  writeAudit.mockReset().mockResolvedValue(undefined);
});

describe("machineKeyFingerprint", () => {
  it("is the start of the recipient's SHA-256, in 8 groups of 4, as the agent prints it", () => {
    const { machine_key } = readJsonFixture(
      "api/status-request-ok-workspaces-with-machine-key.json",
    ) as {
      machine_key: { recipient: string; fingerprint: string };
    };
    expect(machineKeyFingerprint(machine_key.recipient)).toBe(machine_key.fingerprint);
    expect(
      machineKeyFingerprint("age1vgeer9f7gneyklx8hwhxrq3fxurcg5zhm4nzxrvt6ct54xdhy55sjjyp0x"),
    ).toBe("54fa 1757 4a45 eec0 713a ade2 33ce e992");
  });
});

describe.each([
  ["confirmMachineKey", confirmMachineKey, "confirm_machine_key", "machine_key.confirmed"],
  ["dismissMachineKey", dismissMachineKey, "dismiss_machine_key", "machine_key.dismissed"],
] as const)("%s", (_name, decide, rpc, action) => {
  const args = { userId: USER, installationId: INSTALLATION, recipient: RECIPIENT };

  it("decides about the key the page showed, for an owner or admin, and records who did it", async () => {
    await decide(args);
    expect(rpcCalls).toEqual([
      {
        name: rpc,
        args: { p_installation_id: INSTALLATION, p_recipient: RECIPIENT, p_user_id: USER },
      },
    ]);
    expect(writeAudit).toHaveBeenCalledWith({
      orgId: ORG,
      actorUserId: USER,
      action,
      details: {
        installation_id: INSTALLATION,
        name: "Server 1",
        fingerprint: "1621 f426 e5da ea78 8939 9243 1d76 9033",
      },
    });
  });

  it("refuses someone who may not manage the installation, and changes nothing", async () => {
    canManageOrg.mockResolvedValue(false);
    await expect(decide(args)).rejects.toThrow("You are not allowed to do that.");
    expect(rpcCalls).toEqual([]);
  });

  it("refuses an unknown installation the same way, so ids cannot be probed", async () => {
    installation = { data: null, error: null };
    await expect(decide(args)).rejects.toThrow("You are not allowed to do that.");
    expect(rpcCalls).toEqual([]);
  });

  it("refuses a chat installation: its machine keeps no key for secrets", async () => {
    installation = { data: { org_id: ORG, name: "Chat", mode: "chat" }, error: null };
    await expect(decide(args)).rejects.toThrow(MachineKeyError);
    expect(rpcCalls).toEqual([]);
  });

  it("refuses something that is not an age recipient before anything is read", async () => {
    await expect(decide({ ...args, recipient: "age1nope" })).rejects.toThrow(MachineKeyError);
    expect(canManageOrg).not.toHaveBeenCalled();
    expect(rpcCalls).toEqual([]);
  });

  it("says so when the key is no longer waiting for a decision", async () => {
    confirmed = { data: false, error: null };
    await expect(decide(args)).rejects.toThrow(
      "This key is no longer waiting for confirmation: reload the page.",
    );
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it("is our failure, not a refusal, when the database cannot be reached", async () => {
    confirmed = { data: null, error: { message: "connection refused" } };
    await expect(decide(args)).rejects.toSatisfy(
      (error: Error) => !(error instanceof MachineKeyError) && !error.message.includes("refused"),
    );
  });

  it("says the decision stands but is not recorded when the audit log cannot be written", async () => {
    writeAudit.mockRejectedValue(new Error("Could not write the audit log."));
    await expect(decide(args)).rejects.toThrow(
      "The decision was saved, but it could not be recorded in the audit log.",
    );
  });
});
