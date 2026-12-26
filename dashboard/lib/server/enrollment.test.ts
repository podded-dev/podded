import { createHash } from "node:crypto";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { generateToken } from "./tokens";

type Result = { data: unknown; error: unknown };
const calls: { kind: "rpc" | "from"; name: string; method?: string; args: unknown[] }[] = [];
const state: {
  membership: Result;
  installation: Result;
  rpc: Record<string, Result>;
  deleted: Result;
} = {
  membership: { data: null, error: null },
  installation: { data: null, error: null },
  rpc: {},
  deleted: { data: null, error: null },
};

function builder(table: string) {
  const chain: Record<string, unknown> = {};
  for (const method of ["select", "eq", "delete"]) {
    chain[method] = (...args: unknown[]) => {
      calls.push({ kind: "from", name: table, method, args });
      return chain;
    };
  }
  chain.maybeSingle = async () => (table === "memberships" ? state.membership : state.installation);
  chain.then = (resolve: (value: Result) => unknown) => resolve(state.deleted);
  return chain;
}
vi.mock("./admin-client", () => ({
  createAdminClient: () => ({
    from: (table: string) => builder(table),
    rpc: async (name: string, args: unknown) => {
      calls.push({ kind: "rpc", name, args: [args] });
      return state.rpc[name] ?? { data: null, error: { message: "unexpected rpc" } };
    },
  }),
}));

const writeAudit = vi.fn();
vi.mock("./audit", () => ({ writeAudit: (entry: unknown) => writeAudit(entry) }));

import {
  ENROLLMENT_TOKEN_TTL_SECONDS,
  EnrollmentError,
  consumeEnrollmentToken,
  createInstallation,
  enrollAgent,
  revokeInstallation,
} from "./enrollment";

const ORG = "0b6ac2f4-3b7e-4d7c-8d2c-5a1f0e7b9c11";
const USER = "1c7bd3a5-4c8f-4e8d-9e3d-6b2a1f8c0d22";
const INSTALLATION = "2d8ce4b6-5d9a-4f9e-8f4e-7c3b2a9d1e33";
const EXPIRES = "2026-11-06T22:00:00+00:00";

const rpcCalls = () => calls.filter((c) => c.kind === "rpc");
const writes = () =>
  calls.filter(
    (c) => (c.kind === "rpc" && c.name !== "consume_enrollment_token") || c.method === "delete",
  );

beforeEach(() => {
  calls.length = 0;
  writeAudit.mockReset();
  writeAudit.mockResolvedValue(undefined);
  state.membership = { data: { role: "owner" }, error: null };
  state.installation = { data: { org_id: ORG, name: "Server 1" }, error: null };
  state.rpc = {
    create_installation: {
      data: [{ installation_id: INSTALLATION, expires_at: EXPIRES }],
      error: null,
    },
    revoke_installation: { data: true, error: null },
    consume_enrollment_token: { data: [], error: null },
    enroll_installation: { data: [], error: null },
  };
  state.deleted = { data: null, error: null };
});

describe("createInstallation", () => {
  it("creates the installation and returns the plain token once, with its expiry", async () => {
    const result = await createInstallation({ userId: USER, orgId: ORG, name: "Server 1" });
    expect(result.installationId).toBe(INSTALLATION);
    expect(result.expiresAt).toBe(EXPIRES);
    expect(result.token).toMatch(/^enr_[A-Za-z0-9_-]{43}$/);
  });

  it("is valid for 24 hours", () => {
    expect(ENROLLMENT_TOKEN_TTL_SECONDS).toBe(24 * 60 * 60);
  });

  it("sends only the hash of the token to the database, never the token", async () => {
    const { token } = await createInstallation({ userId: USER, orgId: ORG, name: "Server 1" });
    const [call] = rpcCalls().filter((c) => c.name === "create_installation");
    expect(call.args[0]).toEqual({
      p_org_id: ORG,
      p_name: "Server 1",
      p_token_hash: createHash("sha256").update(token).digest("hex"),
      p_ttl_seconds: 86400,
    });
    expect(JSON.stringify(calls)).not.toContain(token);
    expect(JSON.stringify(writeAudit.mock.calls)).not.toContain(token);
  });

  it("trims the name", async () => {
    await createInstallation({ userId: USER, orgId: ORG, name: "  Server 1  " });
    const [call] = rpcCalls();
    expect((call.args[0] as { p_name: string }).p_name).toBe("Server 1");
  });

  it("writes an audit entry saying who created what", async () => {
    await createInstallation({ userId: USER, orgId: ORG, name: "Server 1" });
    expect(writeAudit).toHaveBeenCalledWith({
      orgId: ORG,
      actorUserId: USER,
      action: "installation.created",
      details: { installation_id: INSTALLATION, name: "Server 1" },
    });
  });

  it.each(["owner", "admin"])("allows a %s", async (role) => {
    state.membership = { data: { role }, error: null };
    await expect(createInstallation({ userId: USER, orgId: ORG, name: "S" })).resolves.toBeTruthy();
  });

  it("checks the role against the organization it is asked to write to", async () => {
    await createInstallation({ userId: USER, orgId: ORG, name: "S" });
    const eqs = calls
      .filter((c) => c.name === "memberships" && c.method === "eq")
      .map((c) => c.args);
    expect(eqs).toEqual([
      ["org_id", ORG],
      ["user_id", USER],
    ]);
  });
});

describe("createInstallation: refused callers change nothing", () => {
  const input = { userId: USER, orgId: ORG, name: "Server 1" };

  it.each([
    ["a non-member", { data: null, error: null }],
    ["a read-only role", { data: { role: "viewer" }, error: null }],
    ["an unknown role", { data: { role: "" }, error: null }],
  ])("%s", async (_name, membership) => {
    state.membership = membership;
    await expect(createInstallation(input)).rejects.toMatchObject({ code: "forbidden" });
    expect(writes()).toEqual([]);
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it("a failed role lookup is an error, not a yes", async () => {
    state.membership = { data: null, error: { message: "db down" } };
    await expect(createInstallation(input)).rejects.toThrow();
    expect(writes()).toEqual([]);
  });

  it.each([
    ["an empty name", { name: "" }],
    ["a blank name", { name: "   " }],
    ["a name over 80 characters", { name: "x".repeat(81) }],
    ["an organization that is not a UUID", { orgId: "acme" }],
    ["a user that is not a UUID", { userId: "me" }],
  ])("%s", async (_name, overrides) => {
    await expect(createInstallation({ ...input, ...overrides })).rejects.toMatchObject({
      code: "invalid",
    });
    expect(calls).toEqual([]);
  });
});

describe("createInstallation: failures", () => {
  const input = { userId: USER, orgId: ORG, name: "Server 1" };

  it("throws when the database call fails", async () => {
    state.rpc.create_installation = { data: null, error: { message: "db down" } };
    await expect(createInstallation(input)).rejects.toThrow("Could not create the installation.");
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it("throws on an answer it does not understand", async () => {
    state.rpc.create_installation = { data: [], error: null };
    await expect(createInstallation(input)).rejects.toThrow("Could not create the installation.");
  });

  it("when the audit entry cannot be written, removes the installation again and says so", async () => {
    writeAudit.mockRejectedValue(new Error("Could not write the audit log."));
    await expect(createInstallation(input)).rejects.toMatchObject({ code: "audit_failed" });
    const deletion = calls.filter((c) => c.name === "installations" && c.method === "eq");
    expect(calls.some((c) => c.method === "delete" && c.name === "installations")).toBe(true);
    expect(deletion.map((c) => c.args)).toContainEqual(["id", INSTALLATION]);
  });
});

describe("revokeInstallation", () => {
  const input = { userId: USER, installationId: INSTALLATION };

  it("revokes through the database function for the installation's own organization", async () => {
    await revokeInstallation(input);
    const [call] = rpcCalls();
    expect(call.name).toBe("revoke_installation");
    expect(call.args[0]).toEqual({ p_installation_id: INSTALLATION, p_org_id: ORG });
  });

  it("writes an audit entry", async () => {
    await revokeInstallation(input);
    expect(writeAudit).toHaveBeenCalledWith({
      orgId: ORG,
      actorUserId: USER,
      action: "installation.revoked",
      details: { installation_id: INSTALLATION, name: "Server 1" },
    });
  });

  it("checks the role in the installation's organization, not one the caller names", async () => {
    await revokeInstallation(input);
    const eqs = calls
      .filter((c) => c.name === "memberships" && c.method === "eq")
      .map((c) => c.args);
    expect(eqs).toEqual([
      ["org_id", ORG],
      ["user_id", USER],
    ]);
  });

  it.each([
    ["a non-member", { data: null, error: null }],
    ["a read-only role", { data: { role: "viewer" }, error: null }],
  ])("refuses %s and revokes nothing", async (_name, membership) => {
    state.membership = membership;
    await expect(revokeInstallation(input)).rejects.toMatchObject({ code: "forbidden" });
    expect(writes()).toEqual([]);
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it("answers an unknown installation exactly like a forbidden one (no probing for ids)", async () => {
    state.installation = { data: null, error: null };
    await expect(revokeInstallation(input)).rejects.toMatchObject({ code: "forbidden" });
    expect(writes()).toEqual([]);
  });

  it("refuses when the function says the installation is not in that organization", async () => {
    state.rpc.revoke_installation = { data: false, error: null };
    await expect(revokeInstallation(input)).rejects.toMatchObject({ code: "forbidden" });
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it("rejects an id that is not a UUID before touching anything", async () => {
    await expect(revokeInstallation({ userId: USER, installationId: "abc" })).rejects.toMatchObject(
      {
        code: "invalid",
      },
    );
    expect(calls).toEqual([]);
  });

  it("throws when the database call fails", async () => {
    state.rpc.revoke_installation = { data: null, error: { message: "db down" } };
    await expect(revokeInstallation(input)).rejects.toThrow("Could not revoke the installation.");
  });

  it("keeps the revocation when the audit entry cannot be written, and says so", async () => {
    writeAudit.mockRejectedValue(new Error("Could not write the audit log."));
    await expect(revokeInstallation(input)).rejects.toMatchObject({ code: "audit_failed" });
    expect(rpcCalls().map((c) => c.name)).toEqual(["revoke_installation"]);
    expect(calls.some((c) => c.method === "delete")).toBe(false);
  });
});

describe("consumeEnrollmentToken", () => {
  const { plain, hash } = generateToken("enr_");

  it("returns the installation for a good token, looked up by hash", async () => {
    state.rpc.consume_enrollment_token = {
      data: [{ installation_id: INSTALLATION, org_id: ORG }],
      error: null,
    };
    await expect(consumeEnrollmentToken(plain)).resolves.toEqual({
      installationId: INSTALLATION,
      orgId: ORG,
    });
    expect(rpcCalls()[0].args[0]).toEqual({ p_token_hash: hash });
    expect(JSON.stringify(calls)).not.toContain(plain);
  });

  it("returns null when the database gives no row (unknown, expired or used)", async () => {
    await expect(consumeEnrollmentToken(plain)).resolves.toBeNull();
  });

  it.each([
    ["an empty string", ""],
    ["an agent key", generateToken("agk_").plain],
    ["no prefix", "abcdefghijklmnop"],
    ["odd characters", "enr_abc def"],
    ["a huge value", `enr_${"a".repeat(5000)}`],
  ])("returns null for %s without asking the database", async (_name, value) => {
    await expect(consumeEnrollmentToken(value)).resolves.toBeNull();
    expect(calls).toEqual([]);
  });

  it("throws when the database call fails (not null: that would tell an agent its token is bad)", async () => {
    state.rpc.consume_enrollment_token = { data: null, error: { message: "db down" } };
    await expect(consumeEnrollmentToken(plain)).rejects.toThrow(
      "Could not check the enrollment token.",
    );
  });

  it("throws on an answer it does not understand", async () => {
    state.rpc.consume_enrollment_token = { data: [{ installation_id: "nope" }], error: null };
    await expect(consumeEnrollmentToken(plain)).rejects.toThrow(
      "Could not check the enrollment token.",
    );
  });
});

describe("enrollAgent", () => {
  const { plain, hash } = generateToken("enr_");
  const input = { token: plain, agentVersion: "0.3.1", chartVersion: "1.2.0" };

  it("enrolls in one database call and returns the installation with a fresh agent key", async () => {
    state.rpc.enroll_installation = { data: [{ installation_id: INSTALLATION }], error: null };
    const result = await enrollAgent(input);
    expect(result?.installationId).toBe(INSTALLATION);
    expect(result?.agentKey).toMatch(/^agk_[A-Za-z0-9_-]{43}$/);
    expect(rpcCalls().map((c) => c.name)).toEqual(["enroll_installation"]);
  });

  it("sends only hashes to the database: the token's, and the new key's", async () => {
    state.rpc.enroll_installation = { data: [{ installation_id: INSTALLATION }], error: null };
    const result = await enrollAgent(input);
    expect(rpcCalls()[0].args[0]).toEqual({
      p_token_hash: hash,
      p_key_hash: createHash("sha256").update(result!.agentKey).digest("hex"),
      p_agent_version: "0.3.1",
      p_chart_version: "1.2.0",
    });
    expect(JSON.stringify(calls)).not.toContain(plain);
    expect(JSON.stringify(calls)).not.toContain(result!.agentKey);
  });

  it("gives every enrollment its own key", async () => {
    state.rpc.enroll_installation = { data: [{ installation_id: INSTALLATION }], error: null };
    const first = await enrollAgent(input);
    const second = await enrollAgent(input);
    expect(first!.agentKey).not.toBe(second!.agentKey);
  });

  it("returns null when the database gives no row (unknown, expired, used or revoked)", async () => {
    await expect(enrollAgent(input)).resolves.toBeNull();
  });

  it.each([
    ["an empty string", ""],
    ["an agent key", generateToken("agk_").plain],
    ["odd characters", "enr_abc def"],
    ["a huge value", `enr_${"a".repeat(5000)}`],
  ])("returns null for %s without asking the database", async (_name, token) => {
    await expect(enrollAgent({ ...input, token })).resolves.toBeNull();
    expect(calls).toEqual([]);
  });

  it("throws when the database call fails (not null: that would tell the agent its token is bad)", async () => {
    state.rpc.enroll_installation = { data: null, error: { message: "db down" } };
    await expect(enrollAgent(input)).rejects.toThrow("Could not enroll the agent.");
  });

  it("throws on an answer it does not understand, and never returns the key then", async () => {
    state.rpc.enroll_installation = { data: [{ installation_id: "nope" }], error: null };
    await expect(enrollAgent(input)).rejects.toThrow("Could not enroll the agent.");
  });
});

describe("EnrollmentError", () => {
  it("carries a code and a message that is safe to show", () => {
    const error = new EnrollmentError("forbidden");
    expect(error.code).toBe("forbidden");
    expect(error.message).toBe("You are not allowed to do that.");
    expect(error).toBeInstanceOf(Error);
  });
});
