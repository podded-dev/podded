import { beforeEach, describe, expect, it, vi } from "vitest";

const writeAudit = vi.fn();
vi.mock("./audit", () => ({ writeAudit: (...args: unknown[]) => writeAudit(...args) }));
vi.mock("./admin-client", () => ({ createAdminClient: () => ({}) }));

import {
  completeGitHubConnect,
  type ConnectState,
  type GitHubConnectDeps,
  startGitHubConnect,
  STATE_LIFETIME_MS,
} from "./github-connect";
import { hashToken } from "./tokens";

const ORG = "0b6ac2f4-3b7e-4d7c-8d2c-5a1f0e7b9c11";
const OTHER_ORG = "9c1d2e3f-4a5b-4c6d-8e7f-0a1b2c3d4e5f";
const USER = "7b1f2c3d-4e5f-4a6b-8c9d-0e1f2a3b4c5d";
const OTHER_USER = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
const NOW = new Date("2026-12-01T10:00:00Z");
const USER_TOKEN = "ghu_usertoken";
const ENV = {
  GITHUB_APP_SLUG: "podded-dev",
  GITHUB_APP_CLIENT_ID: "Iv1.client",
  GITHUB_APP_CLIENT_SECRET: "client-secret",
};

/** An in-memory database with the same rules as the migration: one organization per installation. */
function memoryStore() {
  const states = new Map<string, ConnectState>();
  const installations = new Map<number, { orgId: string; accountLogin: string }>();
  const managers = new Set([`${USER}:${ORG}`]);
  return {
    states,
    installations,
    managers,
    store: {
      canManage: async (userId: string, orgId: string) => managers.has(`${userId}:${orgId}`),
      saveState: async (hash: string, state: ConnectState) => void states.set(hash, state),
      takeState: async (hash: string) => {
        const state = states.get(hash) ?? null;
        states.delete(hash);
        return state;
      },
      insertInstallation: async (row: {
        orgId: string;
        installationId: number;
        accountLogin: string;
      }) => {
        if (installations.has(row.installationId)) return "exists" as const;
        installations.set(row.installationId, { orgId: row.orgId, accountLogin: row.accountLogin });
        return "inserted" as const;
      },
      installationOrg: async (id: number) => installations.get(id)?.orgId ?? null,
    },
  };
}

/** GitHub: the code becomes USER_TOKEN, whose user sees `visible` installations. */
function fakeGitHub(
  visible: { id: number; login?: string; type?: string }[],
  opts: { badCode?: boolean } = {},
) {
  const calls: { method: string; url: string }[] = [];
  const fetcher = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push({ method, url });
    if (url === "https://github.com/login/oauth/access_token") {
      return Response.json(
        opts.badCode ? { error: "bad_verification_code" } : { access_token: USER_TOKEN },
      );
    }
    if (url.startsWith("https://api.github.com/user/installations")) {
      const headers = new Headers(init?.headers);
      if (headers.get("authorization") !== `Bearer ${USER_TOKEN}`) {
        return new Response(null, { status: 401 });
      }
      const page = Number(new URL(url).searchParams.get("page"));
      const all = visible.map((i) => ({
        id: i.id,
        account: { login: i.login ?? "acme", type: i.type ?? "Organization" },
      }));
      return Response.json({
        total_count: all.length,
        installations: all.slice((page - 1) * 100, page * 100),
      });
    }
    if (method === "DELETE" && url.endsWith("/token")) return new Response(null, { status: 204 });
    return new Response(null, { status: 404 });
  });
  return { fetcher, calls };
}

let db: ReturnType<typeof memoryStore>;

function deps(fetcher: typeof fetch, now = NOW): GitHubConnectDeps {
  return { store: db.store, env: ENV, fetch: fetcher, now: () => now };
}

/** Starts a connect as USER for ORG and returns the plain state GitHub would send back. */
async function start(): Promise<string> {
  const url = await startGitHubConnect({ userId: USER, orgId: ORG }, deps(fakeGitHub([]).fetcher));
  return new URL(url).searchParams.get("state")!;
}

beforeEach(() => {
  db = memoryStore();
  writeAudit.mockReset().mockResolvedValue(undefined);
});

describe("startGitHubConnect", () => {
  it("sends an owner or admin to the App's install page with a state stored only hashed", async () => {
    const url = await startGitHubConnect(
      { userId: USER, orgId: ORG },
      deps(fakeGitHub([]).fetcher),
    );
    expect(url).toMatch(/^https:\/\/github\.com\/apps\/podded-dev\/installations\/new\?state=/);
    const state = new URL(url).searchParams.get("state")!;
    expect(state.length).toBeGreaterThanOrEqual(43);
    expect(db.states.has(state)).toBe(false);
    expect(db.states.get(hashToken(state))).toEqual({
      orgId: ORG,
      userId: USER,
      expiresAt: new Date(NOW.getTime() + STATE_LIFETIME_MS),
    });
  });

  it("refuses someone who does not manage the organization, and stores nothing", async () => {
    await expect(
      startGitHubConnect({ userId: OTHER_USER, orgId: ORG }, deps(fakeGitHub([]).fetcher)),
    ).rejects.toMatchObject({ code: "forbidden" });
    expect(db.states.size).toBe(0);
  });

  it("says the App is not configured when it is not", async () => {
    await expect(
      startGitHubConnect(
        { userId: USER, orgId: ORG },
        { ...deps(fakeGitHub([]).fetcher), env: null },
      ),
    ).rejects.toMatchObject({ code: "not_configured" });
  });
});

describe("completeGitHubConnect", () => {
  it("links an installation the user can see: one row, one audit entry, token revoked", async () => {
    const state = await start();
    const github = fakeGitHub([{ id: 7 }, { id: 42, login: "acme", type: "Organization" }]);

    const result = await completeGitHubConnect(
      { userId: USER, state, code: "code", installationId: 42 },
      deps(github.fetcher),
    );

    expect(result).toEqual({ orgId: ORG, accountLogin: "acme", alreadyConnected: false });
    expect([...db.installations]).toEqual([[42, { orgId: ORG, accountLogin: "acme" }]]);
    expect(writeAudit).toHaveBeenCalledTimes(1);
    expect(writeAudit).toHaveBeenCalledWith({
      orgId: ORG,
      actorUserId: USER,
      action: "github.connected",
      details: { installation_id: 42, account_login: "acme", account_type: "Organization" },
    });
    expect(JSON.stringify(writeAudit.mock.calls)).not.toContain(USER_TOKEN);
    expect(github.calls.at(-1)).toEqual({
      method: "DELETE",
      url: "https://api.github.com/applications/Iv1.client/token",
    });
  });

  it("refuses a forged installation_id: one the user's token does not list", async () => {
    const state = await start();
    const github = fakeGitHub([{ id: 7 }]);

    await expect(
      completeGitHubConnect(
        { userId: USER, state, code: "code", installationId: 42 },
        deps(github.fetcher),
      ),
    ).rejects.toMatchObject({ code: "not_yours" });

    expect(db.installations.size).toBe(0);
    expect(writeAudit).not.toHaveBeenCalled();
    // The token is revoked on refusal too.
    expect(github.calls.some((c) => c.method === "DELETE")).toBe(true);
  });

  it("finds an installation past the first page of the list", async () => {
    const state = await start();
    const many = Array.from({ length: 150 }, (_, i) => ({ id: i + 1 }));
    await completeGitHubConnect(
      { userId: USER, state, code: "code", installationId: 140 },
      deps(fakeGitHub(many).fetcher),
    );
    expect(db.installations.has(140)).toBe(true);
  });

  it("refuses a reused state: it works once, even after a success", async () => {
    const state = await start();
    const github = fakeGitHub([{ id: 42 }]);
    await completeGitHubConnect(
      { userId: USER, state, code: "code", installationId: 42 },
      deps(github.fetcher),
    );

    await expect(
      completeGitHubConnect(
        { userId: USER, state, code: "code", installationId: 42 },
        deps(github.fetcher),
      ),
    ).rejects.toMatchObject({ code: "invalid_state" });
    expect(writeAudit).toHaveBeenCalledTimes(1);
  });

  it("refuses a state used by a request that failed: it is used up anyway", async () => {
    const state = await start();
    await expect(
      completeGitHubConnect(
        { userId: USER, state, code: "bad", installationId: 42 },
        deps(fakeGitHub([{ id: 42 }], { badCode: true }).fetcher),
      ),
    ).rejects.toMatchObject({ code: "failed" });

    await expect(
      completeGitHubConnect(
        { userId: USER, state, code: "code", installationId: 42 },
        deps(fakeGitHub([{ id: 42 }]).fetcher),
      ),
    ).rejects.toMatchObject({ code: "invalid_state" });
  });

  it("refuses an unknown state without calling GitHub", async () => {
    const github = fakeGitHub([{ id: 42 }]);
    await expect(
      completeGitHubConnect(
        { userId: USER, state: "made-up", code: "code", installationId: 42 },
        deps(github.fetcher),
      ),
    ).rejects.toMatchObject({ code: "invalid_state" });
    expect(github.fetcher).not.toHaveBeenCalled();
    expect(db.installations.size).toBe(0);
  });

  it("refuses a state made for another user", async () => {
    const state = await start();
    db.managers.add(`${OTHER_USER}:${ORG}`);
    await expect(
      completeGitHubConnect(
        { userId: OTHER_USER, state, code: "code", installationId: 42 },
        deps(fakeGitHub([{ id: 42 }]).fetcher),
      ),
    ).rejects.toMatchObject({ code: "invalid_state" });
  });

  it("refuses an expired state", async () => {
    const state = await start();
    const later = new Date(NOW.getTime() + STATE_LIFETIME_MS);
    await expect(
      completeGitHubConnect(
        { userId: USER, state, code: "code", installationId: 42 },
        deps(fakeGitHub([{ id: 42 }]).fetcher, later),
      ),
    ).rejects.toMatchObject({ code: "invalid_state" });
  });

  it("refuses a user who lost their role since the state was made", async () => {
    const state = await start();
    db.managers.clear();
    const github = fakeGitHub([{ id: 42 }]);
    await expect(
      completeGitHubConnect(
        { userId: USER, state, code: "code", installationId: 42 },
        deps(github.fetcher),
      ),
    ).rejects.toMatchObject({ code: "forbidden" });
    expect(github.fetcher).not.toHaveBeenCalled();
  });

  it("refuses an installation already linked to another organization", async () => {
    db.installations.set(42, { orgId: OTHER_ORG, accountLogin: "acme" });
    const state = await start();
    await expect(
      completeGitHubConnect(
        { userId: USER, state, code: "code", installationId: 42 },
        deps(fakeGitHub([{ id: 42 }]).fetcher),
      ),
    ).rejects.toMatchObject({ code: "claimed" });
    expect(db.installations.get(42)?.orgId).toBe(OTHER_ORG);
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it("accepts an installation already linked to the same organization, without a new entry", async () => {
    db.installations.set(42, { orgId: ORG, accountLogin: "acme" });
    const state = await start();
    const result = await completeGitHubConnect(
      { userId: USER, state, code: "code", installationId: 42 },
      deps(fakeGitHub([{ id: 42 }]).fetcher),
    );
    expect(result.alreadyConnected).toBe(true);
    expect(db.installations.size).toBe(1);
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it("refuses an enterprise-wide installation", async () => {
    const state = await start();
    await expect(
      completeGitHubConnect(
        { userId: USER, state, code: "code", installationId: 42 },
        deps(fakeGitHub([{ id: 42, type: "Enterprise" }]).fetcher),
      ),
    ).rejects.toMatchObject({ code: "failed" });
    expect(db.installations.size).toBe(0);
  });

  it("fails without detail when GitHub cannot be reached", async () => {
    const state = await start();
    const down = vi.fn(async () => {
      throw new Error("connect ECONNREFUSED 140.82.112.3:443");
    });
    await expect(
      completeGitHubConnect(
        { userId: USER, state, code: "code", installationId: 42 },
        deps(down as unknown as typeof fetch),
      ),
    ).rejects.toSatisfy(
      (error: Error & { code?: string }) =>
        error.code === "failed" && !error.message.includes("ECONNREFUSED"),
    );
  });
});
