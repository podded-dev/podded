import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Result = { data: unknown; error: unknown };

const audit = vi.fn<(entry: unknown) => Promise<void>>();
vi.mock("./audit", () => ({ writeAudit: (entry: unknown) => audit(entry) }));

/** What each table answers, and what was asked of it. */
let installationRow: Result;
let membershipRow: Result;
let updateResult: Result;
const updates: { values: unknown; eq: unknown[][] }[] = [];
const selected: { table: string; eq: unknown[][] }[] = [];

vi.mock("./admin-client", () => ({
  createAdminClient: () => ({
    from(table: string) {
      const eq: unknown[][] = [];
      const chain = {
        select() {
          selected.push({ table, eq });
          return chain;
        },
        update(values: unknown) {
          updates.push({ values, eq });
          return chain;
        },
        eq(...args: unknown[]) {
          eq.push(args);
          return chain;
        },
        maybeSingle: async () => (table === "memberships" ? membershipRow : installationRow),
        then: (resolve: (value: Result) => unknown) => Promise.resolve(updateResult).then(resolve),
      };
      return chain;
    },
  }),
}));

import { ReleaseTargetError, setTargetRelease } from "./release-target";

const USER = "11111111-1111-4111-8111-111111111111";
const ORG = "22222222-2222-4222-8222-222222222222";
const INSTALLATION = "33333333-3333-4333-8333-333333333333";
const SHA = "0123456789abcdef".repeat(4);

beforeEach(() => {
  audit.mockReset().mockResolvedValue(undefined);
  updates.length = 0;
  selected.length = 0;
  installationRow = { data: { org_id: ORG, name: "Machine 1" }, error: null };
  membershipRow = { data: { role: "admin" }, error: null };
  updateResult = { data: null, error: null };
  vi.stubEnv("PRIVATE_AI_RELEASE_VERSION", "0.6.0");
  vi.stubEnv("PRIVATE_AI_RELEASE_SHA256", SHA);
  vi.stubEnv("PRIVATE_AI_RELEASE_BASE_URL", "https://releases.example.com/private-ai");
  vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://dashboard.example.com");
});
afterEach(() => vi.unstubAllEnvs());

describe("setTargetRelease", () => {
  it("records the release the dashboard offers, with its checksum and the time", async () => {
    const before = Date.now();
    await expect(setTargetRelease({ userId: USER, installationId: INSTALLATION })).resolves.toEqual(
      { version: "0.6.0" },
    );
    expect(updates).toHaveLength(1);
    const written = updates[0].values as Record<string, string>;
    expect(written.target_release_version).toBe("0.6.0");
    expect(written.target_release_sha256).toBe(SHA);
    expect(Date.parse(written.target_release_at)).toBeGreaterThanOrEqual(before);
  });

  it("takes the version and checksum from its own configuration, never from the caller", async () => {
    // The only thing a caller names is which installation: there is no version parameter to pass.
    await setTargetRelease({ userId: USER, installationId: INSTALLATION });
    vi.stubEnv("PRIVATE_AI_RELEASE_VERSION", "0.7.0");
    vi.stubEnv("PRIVATE_AI_RELEASE_SHA256", "ab".repeat(32));
    await setTargetRelease({ userId: USER, installationId: INSTALLATION });
    const written = updates[1].values as Record<string, string>;
    expect(written.target_release_version).toBe("0.7.0");
    expect(written.target_release_sha256).toBe("ab".repeat(32));
  });

  it("writes only that one installation's row", async () => {
    await setTargetRelease({ userId: USER, installationId: INSTALLATION });
    expect(updates[0].eq).toEqual([["id", INSTALLATION]]);
  });

  it("records who asked for it in the audit log", async () => {
    await setTargetRelease({ userId: USER, installationId: INSTALLATION });
    expect(audit).toHaveBeenCalledWith({
      orgId: ORG,
      actorUserId: USER,
      action: "installation.update_requested",
      details: { installation_id: INSTALLATION, name: "Machine 1", release_version: "0.6.0" },
    });
  });

  it("refuses a user who is not a manager of the installation's organization", async () => {
    membershipRow = { data: null, error: null };
    await expect(setTargetRelease({ userId: USER, installationId: INSTALLATION })).rejects.toThrow(
      ReleaseTargetError,
    );
    expect(updates).toHaveLength(0);
  });

  it("refuses an installation that does not exist exactly like one of another organization", async () => {
    // Otherwise a signed-in user could tell the two apart and probe for ids.
    membershipRow = { data: null, error: null };
    const notMine = await setTargetRelease({
      userId: USER,
      installationId: INSTALLATION,
    }).catch((error: ReleaseTargetError) => error);

    membershipRow = { data: { role: "admin" }, error: null };
    installationRow = { data: null, error: null };
    const missing = await setTargetRelease({
      userId: USER,
      installationId: INSTALLATION,
    }).catch((error: ReleaseTargetError) => error);

    expect((notMine as ReleaseTargetError).code).toBe("forbidden");
    expect((missing as ReleaseTargetError).code).toBe("forbidden");
    expect((missing as ReleaseTargetError).message).toBe((notMine as ReleaseTargetError).message);
    expect(updates).toHaveLength(0);
  });

  it("refuses when the dashboard has no release to offer", async () => {
    vi.stubEnv("PRIVATE_AI_RELEASE_SHA256", "");
    const failure = setTargetRelease({ userId: USER, installationId: INSTALLATION });
    await expect(failure).rejects.toMatchObject({ code: "no_release" });
    expect(updates).toHaveLength(0);
  });

  it("refuses an installation id that is not an id, without asking the database", async () => {
    await expect(setTargetRelease({ userId: USER, installationId: "not-an-id" })).rejects.toThrow(
      ReleaseTargetError,
    );
    expect(selected).toHaveLength(0);
  });

  it("says so when the write failed, and writes no audit entry", async () => {
    updateResult = { data: null, error: { message: "boom" } };
    await expect(
      setTargetRelease({ userId: USER, installationId: INSTALLATION }),
    ).rejects.toThrow();
    expect(audit).not.toHaveBeenCalled();
  });

  it("says so when the request cannot be recorded in the audit log", async () => {
    audit.mockRejectedValue(new Error("no"));
    await expect(
      setTargetRelease({ userId: USER, installationId: INSTALLATION }),
    ).rejects.toMatchObject({ code: "audit_failed" });
  });
});
