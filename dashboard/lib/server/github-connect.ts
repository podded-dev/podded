import "server-only";

import { randomBytes } from "node:crypto";

import { z } from "zod";

import { createAdminClient } from "./admin-client";
import { writeAudit } from "./audit";
import { type GitHubAppEnv, getGitHubAppEnv, installUrl } from "./github-app";
import { canManageOrg } from "./manage-access";
import { hashToken } from "./tokens";

// Connecting an organization to the Podded GitHub App (docs/specs/previews.md §4.3, #243).
//
// 1. An owner or admin asks to connect: a single-use `state` (random, ten minutes, tied to them and
//    their organization, stored hashed) and a redirect to the App's install page.
// 2. GitHub sends them back to /api/github/setup with `installation_id`, `code` and the `state`.
// 3. The `state` is used up whatever happens next. The `code` becomes a user token, which lists the
//    installations that user can see. The `installation_id` of the redirect is accepted only if it is
//    in that list: anyone can type an id into a URL. The token is then revoked and dropped.
// 4. One `github_installations` row and one audit entry. An installation already linked to another
//    organization is refused.

/** How long a `state` is valid. Installing the App rarely takes more than a minute or two. */
export const STATE_LIFETIME_MS = 10 * 60_000;
const GITHUB_TIMEOUT_MS = 10_000;
/** Pages of `GET /user/installations` read at most (100 each): far more than anyone has. */
const MAX_INSTALLATION_PAGES = 10;

export const CONNECT_ERRORS = [
  "not_configured",
  "forbidden",
  "invalid_state",
  "cancelled",
  "not_yours",
  "claimed",
  "failed",
] as const;
export type ConnectErrorCode = (typeof CONNECT_ERRORS)[number];

/** A refusal. Its code goes in a URL and picks a message; it never carries anything from GitHub. */
export class GitHubConnectError extends Error {
  constructor(readonly code: ConnectErrorCode) {
    super(`GitHub connect refused: ${code}`);
    this.name = "GitHubConnectError";
  }
}

export type ConnectState = { orgId: string; userId: string; expiresAt: Date };

/** What the flow needs from the database. The default is the service role; tests pass their own. */
export type GitHubConnectStore = {
  canManage(userId: string, orgId: string): Promise<boolean>;
  saveState(stateHash: string, state: ConnectState): Promise<void>;
  /** Deletes the state and returns it, so it can be used once. Null when there is none. */
  takeState(stateHash: string): Promise<ConnectState | null>;
  /** "exists" when the installation is already linked, to this organization or another one. */
  insertInstallation(row: {
    orgId: string;
    installationId: number;
    accountLogin: string;
    accountType: "Organization" | "User";
    createdBy: string;
  }): Promise<"inserted" | "exists">;
  /** The organization an installation is linked to, or null. */
  installationOrg(installationId: number): Promise<string | null>;
};

export type GitHubConnectDeps = {
  store: GitHubConnectStore;
  env: GitHubAppEnv | null;
  fetch: typeof fetch;
  now: () => Date;
};

function defaultDeps(): GitHubConnectDeps {
  return {
    store: adminStore(),
    env: getGitHubAppEnv(),
    fetch: globalThis.fetch,
    now: () => new Date(),
  };
}

// ---------------------------------------------------------------- step 1: start

/**
 * The URL of the App's install page, with a new `state`. Only an owner or admin of the organization
 * may connect it.
 */
export async function startGitHubConnect(
  input: { userId: string; orgId: string },
  deps: GitHubConnectDeps = defaultDeps(),
): Promise<string> {
  if (!deps.env) throw new GitHubConnectError("not_configured");
  if (!(await deps.store.canManage(input.userId, input.orgId))) {
    throw new GitHubConnectError("forbidden");
  }
  const state = randomBytes(32).toString("base64url");
  await deps.store.saveState(hashToken(state), {
    orgId: input.orgId,
    userId: input.userId,
    expiresAt: new Date(deps.now().getTime() + STATE_LIFETIME_MS),
  });
  return installUrl(deps.env, state);
}

// ---------------------------------------------------------------- steps 2 to 4: the callback

export type ConnectResult = { orgId: string; accountLogin: string; alreadyConnected: boolean };

/**
 * Checks GitHub's redirect and links the installation to the organization the `state` was made for.
 * `userId` is the logged-in user, verified with Supabase. Throws GitHubConnectError.
 */
export async function completeGitHubConnect(
  input: { userId: string; state: string; code: string; installationId: number },
  deps: GitHubConnectDeps = defaultDeps(),
): Promise<ConnectResult> {
  const { env, store } = deps;
  if (!env) throw new GitHubConnectError("not_configured");

  // Used up first, so it is single-use even when what follows fails.
  const state = await store.takeState(hashToken(input.state));
  if (
    !state ||
    state.userId !== input.userId ||
    state.expiresAt.getTime() <= deps.now().getTime()
  ) {
    throw new GitHubConnectError("invalid_state");
  }
  // Checked again: the user may have lost their role in the ten minutes.
  if (!(await store.canManage(input.userId, state.orgId))) {
    throw new GitHubConnectError("forbidden");
  }

  const token = await exchangeCode(env, input.code, deps.fetch);
  let account: InstallationAccount | null;
  try {
    account = await findUserInstallation(token, input.installationId, deps.fetch);
  } finally {
    await revokeUserToken(env, token, deps.fetch);
  }
  if (!account) throw new GitHubConnectError("not_yours");

  const inserted = await store.insertInstallation({
    orgId: state.orgId,
    installationId: input.installationId,
    accountLogin: account.login,
    accountType: account.type,
    createdBy: input.userId,
  });
  if (inserted === "exists") {
    if ((await store.installationOrg(input.installationId)) !== state.orgId) {
      throw new GitHubConnectError("claimed");
    }
    // Installed again, or "Configure" on GitHub: already linked here, nothing new to record.
    return { orgId: state.orgId, accountLogin: account.login, alreadyConnected: true };
  }

  await writeAudit({
    orgId: state.orgId,
    actorUserId: input.userId,
    action: "github.connected",
    details: {
      installation_id: input.installationId,
      account_login: account.login,
      account_type: account.type,
    },
  });
  return { orgId: state.orgId, accountLogin: account.login, alreadyConnected: false };
}

// ---------------------------------------------------------------- GitHub

const GITHUB_API = "https://api.github.com";
const API_HEADERS = {
  Accept: "application/vnd.github+json",
  "X-GitHub-Api-Version": "2022-11-28",
};

const tokenResponse = z.object({ access_token: z.string().min(1) });

/** The user token for the `code` of the redirect. A refused or expired code is "failed". */
async function exchangeCode(env: GitHubAppEnv, code: string, fetcher: typeof fetch) {
  const response = await fetcher("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({
      client_id: env.GITHUB_APP_CLIENT_ID,
      client_secret: env.GITHUB_APP_CLIENT_SECRET,
      code,
    }),
    signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS),
  }).catch(() => null);
  // GitHub answers 200 with { error } for a bad code, so the body decides.
  const parsed = tokenResponse.safeParse(await response?.json().catch(() => null));
  if (!response?.ok || !parsed.success) throw new GitHubConnectError("failed");
  return parsed.data.access_token;
}

const installationsPage = z.object({
  installations: z.array(
    z.object({
      id: z.number().int(),
      account: z.object({ login: z.string().min(1).max(100), type: z.string() }).nullable(),
    }),
  ),
});

type InstallationAccount = { login: string; type: "Organization" | "User" };

/** The installation's account if the token's user can see it, else null. */
async function findUserInstallation(
  token: string,
  installationId: number,
  fetcher: typeof fetch,
): Promise<InstallationAccount | null> {
  for (let page = 1; page <= MAX_INSTALLATION_PAGES; page++) {
    const response = await fetcher(`${GITHUB_API}/user/installations?per_page=100&page=${page}`, {
      headers: { ...API_HEADERS, Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS),
    }).catch(() => null);
    const parsed = installationsPage.safeParse(await response?.json().catch(() => null));
    if (!response?.ok || !parsed.success) throw new GitHubConnectError("failed");

    const match = parsed.data.installations.find((i) => i.id === installationId);
    if (match) {
      const type = match.account?.type;
      // An enterprise-wide installation has no organization or user to show: not supported.
      if (!match.account || (type !== "Organization" && type !== "User")) {
        throw new GitHubConnectError("failed");
      }
      return { login: match.account.login, type };
    }
    if (parsed.data.installations.length < 100) return null;
  }
  return null;
}

/** Revokes the user token: it was only needed to list installations. Best effort. */
async function revokeUserToken(env: GitHubAppEnv, token: string, fetcher: typeof fetch) {
  const basic = Buffer.from(`${env.GITHUB_APP_CLIENT_ID}:${env.GITHUB_APP_CLIENT_SECRET}`).toString(
    "base64",
  );
  await fetcher(
    `${GITHUB_API}/applications/${encodeURIComponent(env.GITHUB_APP_CLIENT_ID)}/token`,
    {
      method: "DELETE",
      headers: {
        ...API_HEADERS,
        Authorization: `Basic ${basic}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ access_token: token }),
      signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS),
    },
  ).catch(() => null);
}

// ---------------------------------------------------------------- the database

const stateRow = z.object({ org_id: z.uuid(), user_id: z.uuid(), expires_at: z.string() });
const UNIQUE_VIOLATION = "23505";

function adminStore(): GitHubConnectStore {
  const admin = createAdminClient();
  const failed = () => new GitHubConnectError("failed");
  return {
    canManage: (userId, orgId) => canManageOrg(admin, userId, orgId),

    async saveState(stateHash, state) {
      // Expired states are cleared here: nothing else needs them gone sooner.
      await admin.from("github_connect_states").delete().lt("expires_at", new Date().toISOString());
      const { error } = await admin.from("github_connect_states").insert({
        state_hash: stateHash,
        org_id: state.orgId,
        user_id: state.userId,
        expires_at: state.expiresAt.toISOString(),
      });
      if (error) throw failed();
    },

    async takeState(stateHash) {
      const { data, error } = await admin
        .from("github_connect_states")
        .delete()
        .eq("state_hash", stateHash)
        .select("org_id, user_id, expires_at");
      if (error) throw failed();
      const row = stateRow.safeParse(data?.[0]);
      if (!row.success) return null;
      return {
        orgId: row.data.org_id,
        userId: row.data.user_id,
        expiresAt: new Date(row.data.expires_at),
      };
    },

    async insertInstallation(row) {
      const { error } = await admin.from("github_installations").insert({
        org_id: row.orgId,
        installation_id: row.installationId,
        account_login: row.accountLogin,
        account_type: row.accountType,
        created_by: row.createdBy,
      });
      if (error?.code === UNIQUE_VIOLATION) return "exists";
      if (error) throw failed();
      return "inserted";
    },

    async installationOrg(installationId) {
      const { data, error } = await admin
        .from("github_installations")
        .select("org_id")
        .eq("installation_id", installationId)
        .maybeSingle();
      if (error) throw failed();
      return z.object({ org_id: z.uuid() }).safeParse(data).data?.org_id ?? null;
    },
  };
}
