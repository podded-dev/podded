import "server-only";

import { createSign } from "node:crypto";

import { z } from "zod";

// The Podded App's installation tokens (docs/specs/previews.md §4.6). A token is asked for one
// repository with `deployments: write` and nothing else, kept in this process's memory for at most
// 50 minutes, and never stored, logged or sent to a machine. Code that uses one takes it from
// tokenFor() for each call rather than keeping it.

export type AppCredentials = { appId: string; privateKey: string };

const GITHUB_API = "https://api.github.com";
const GITHUB_TIMEOUT_MS = 10_000;
/** How long a token is kept, at most: GitHub's last an hour. */
const KEPT_MS = 50 * 60_000;
/** A token is not used in its last minutes, in case a call takes long. */
const EXPIRY_MARGIN_MS = 5 * 60_000;

const base64url = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");

/** The App's own JWT (RS256): issued a minute back for clock drift, valid 9 minutes. */
export function appJwt(credentials: AppCredentials, now: Date): string {
  const issuedAt = Math.floor(now.getTime() / 1000) - 60;
  const unsigned = `${base64url({ alg: "RS256", typ: "JWT" })}.${base64url({
    iss: credentials.appId,
    iat: issuedAt,
    exp: issuedAt + 10 * 60,
  })}`;
  const signature = createSign("RSA-SHA256").update(unsigned).sign(credentials.privateKey);
  return `${unsigned}.${signature.toString("base64url")}`;
}

const tokenAnswer = z.object({ token: z.string().min(1), expires_at: z.iso.datetime() });

export type InstallationTokens = {
  /** A token for one repository (`owner/name`) of a GitHub installation, with deployments: write only. */
  tokenFor(installationId: number, repo: string): Promise<string>;
};

export function createInstallationTokens(
  credentials: AppCredentials,
  deps: { fetch: typeof fetch; now: () => Date },
): InstallationTokens {
  const kept = new Map<string, { token: string; until: number }>();

  return {
    async tokenFor(installationId, repo) {
      const key = `${installationId}/${repo}`;
      const now = deps.now();
      const cached = kept.get(key);
      if (cached && cached.until > now.getTime()) return cached.token;
      kept.delete(key);

      const name = repo.split("/")[1];
      const response = await deps.fetch(
        `${GITHUB_API}/app/installations/${installationId}/access_tokens`,
        {
          method: "POST",
          headers: {
            Accept: "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
            Authorization: `Bearer ${appJwt(credentials, now)}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ repositories: [name], permissions: { deployments: "write" } }),
          signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS),
        },
      );
      const answer = tokenAnswer.safeParse(await response.json().catch(() => null));
      if (!response.ok || !answer.success) {
        throw new Error(`Could not get an installation token (${response.status}).`);
      }
      const until = Math.min(
        now.getTime() + KEPT_MS,
        Date.parse(answer.data.expires_at) - EXPIRY_MARGIN_MS,
      );
      kept.set(key, { token: answer.data.token, until });
      return answer.data.token;
    },
  };
}
