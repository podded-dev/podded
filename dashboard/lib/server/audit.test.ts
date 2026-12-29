import { beforeEach, describe, expect, it, vi } from "vitest";

import { generateToken } from "./tokens";

const inserted: { table: string; row: unknown }[] = [];
let result: { error: unknown } = { error: null };
vi.mock("./admin-client", () => ({
  createAdminClient: () => ({
    from: (table: string) => ({
      insert: async (row: unknown) => {
        inserted.push({ table, row });
        return result;
      },
    }),
  }),
}));

import { AUDIT_ACTIONS, type AuditAction, writeAudit } from "./audit";

const ORG = "0b6ac2f4-3b7e-4d7c-8d2c-5a1f0e7b9c11";
const USER = "1c7bd3a5-4c8f-4e8d-9e3d-6b2a1f8c0d22";

beforeEach(() => {
  inserted.length = 0;
  result = { error: null };
});

describe("writeAudit", () => {
  it("inserts one row into audit_log", async () => {
    await writeAudit({
      orgId: ORG,
      actorUserId: USER,
      action: "installation.created",
      details: { installation_id: "abc", name: "Server 1" },
    });
    expect(inserted).toEqual([
      {
        table: "audit_log",
        row: {
          org_id: ORG,
          actor_user_id: USER,
          action: "installation.created",
          details: { installation_id: "abc", name: "Server 1" },
        },
      },
    ]);
  });

  it("allows only the actions we chose to record", () => {
    expect([...AUDIT_ACTIONS]).toEqual([
      "installation.created",
      "installation.revoked",
      "installation.archived",
      "installation.restored",
      "installation.update_requested",
      "settings.saved",
      "settings.restored",
      "gateway.key_saved",
      "gateway.key_removed",
      "application_secret.saved",
      "application_secret.removed",
      "mcp_link.created",
      "mcp_token.connected",
      "mcp_token.removed",
      "cost_inputs.saved",
      "member.invited",
      "member.removed",
      "github.connected",
      "preview.rebuilt",
      "preview.stopped",
      "machine_key.reported",
      "machine_key.confirmed",
      "machine_key.dismissed",
      "blocked_host.dismissed",
    ]);
  });

  it.each([...["installation.created", "member.removed"]] as AuditAction[])(
    "accepts %s",
    async (action) => {
      await expect(writeAudit({ orgId: ORG, actorUserId: USER, action })).resolves.toBeUndefined();
    },
  );

  it("stores an empty object when there are no details", async () => {
    await writeAudit({ orgId: ORG, actorUserId: USER, action: "settings.saved" });
    expect((inserted[0].row as { details: unknown }).details).toEqual({});
  });

  it("allows no actor, for something the system did", async () => {
    await writeAudit({ orgId: ORG, actorUserId: null, action: "installation.revoked" });
    expect((inserted[0].row as { actor_user_id: unknown }).actor_user_id).toBeNull();
  });
});

describe("writeAudit: secrets never reach the table", () => {
  it("removes a token placed in details", async () => {
    const { plain } = generateToken("enr_");
    await writeAudit({
      orgId: ORG,
      actorUserId: USER,
      action: "installation.created",
      details: { note: `command was --agent-token ${plain}`, installation_id: "abc" },
    });
    const stored = JSON.stringify(inserted[0].row);
    expect(stored).not.toContain(plain);
    expect(stored).not.toContain(plain.slice(4));
    expect(stored).toContain("abc");
  });

  it("removes an agent key, a hash, and anything under a secret-named field", async () => {
    const key = generateToken("agk_");
    await writeAudit({
      orgId: ORG,
      actorUserId: USER,
      action: "installation.revoked",
      details: { agent_key: key.plain, where: key.hash, nested: { token: "anything" } },
    });
    const stored = JSON.stringify(inserted[0].row);
    expect(stored).not.toContain(key.plain.slice(4));
    expect(stored).not.toContain(key.hash);
    expect(stored).not.toContain("anything");
  });

  it("does not change the object the caller passed", async () => {
    const { plain } = generateToken("enr_");
    const details = { note: plain };
    await writeAudit({ orgId: ORG, actorUserId: USER, action: "settings.saved", details });
    expect(details.note).toBe(plain);
  });
});

describe("writeAudit: whatever the details hold, the insert gets valid JSON", () => {
  it("accepts a bigint, a function and a Date", async () => {
    await writeAudit({
      orgId: ORG,
      actorUserId: USER,
      action: "settings.saved",
      details: { version: BigInt(3), cb: () => 1, at: new Date("2026-11-05T12:00:00.000Z") },
    });
    const row = inserted[0].row as { details: unknown };
    expect(() => JSON.stringify(row.details)).not.toThrow();
    expect(row.details).toEqual({ version: "3", cb: "[function]", at: "2026-11-05T12:00:00.000Z" });
  });

  it("removes a token used as a key", async () => {
    const { plain } = generateToken("enr_");
    await writeAudit({
      orgId: ORG,
      actorUserId: USER,
      action: "settings.saved",
      details: { [plain]: 1 },
    });
    expect(JSON.stringify(inserted[0].row)).not.toContain(plain.slice(4));
  });

  it("refuses details larger than 8 KB (ids and names, not content)", async () => {
    await expect(
      writeAudit({
        orgId: ORG,
        actorUserId: USER,
        action: "settings.saved",
        details: { dump: "x".repeat(9000) },
      }),
    ).rejects.toThrow("Invalid audit entry.");
    expect(inserted).toEqual([]);
  });

  it("accepts details just under the cap", async () => {
    await writeAudit({
      orgId: ORG,
      actorUserId: USER,
      action: "settings.saved",
      details: { note: "x".repeat(8000) },
    });
    expect(inserted).toHaveLength(1);
  });
});

describe("writeAudit: bad input is refused before anything is written", () => {
  it.each([
    ["an unknown action", { action: "user.deleted" }],
    ["an organization that is not a UUID", { orgId: "acme" }],
    ["an actor that is not a UUID", { actorUserId: "me" }],
    ["details that are not an object", { details: "text" }],
    ["details that are a list", { details: [1, 2] }],
  ])("%s", async (_name, overrides) => {
    const input = { orgId: ORG, actorUserId: USER, action: "settings.saved", ...overrides };
    // @ts-expect-error deliberately wrong input
    await expect(writeAudit(input)).rejects.toThrow("Invalid audit entry.");
    expect(inserted).toEqual([]);
  });
});

describe("writeAudit: when the insert fails", () => {
  it("throws, so the caller can decide what an unaudited action means", async () => {
    result = { error: { message: "db down" } };
    await expect(
      writeAudit({ orgId: ORG, actorUserId: USER, action: "settings.saved" }),
    ).rejects.toThrow("Could not write the audit log.");
  });

  it("wraps a failure of the call itself (network), without its message", async () => {
    result = Promise.reject(new Error("ECONNRESET to https://secret.example")) as never;
    const error = await writeAudit({
      orgId: ORG,
      actorUserId: USER,
      action: "settings.saved",
    }).catch((e) => e);
    expect(error.message).toBe("Could not write the audit log.");
  });

  it("does not put the entry's details in the error", async () => {
    const { plain } = generateToken("enr_");
    result = { error: { message: `failed: ${plain}` } };
    const error = await writeAudit({
      orgId: ORG,
      actorUserId: USER,
      action: "settings.saved",
      details: { note: plain },
    }).catch((e) => e);
    expect(String(error.message)).not.toContain(plain);
  });
});
