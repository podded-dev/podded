import "server-only";

import { z } from "zod";

import { repoUrlOf } from "@/lib/previews";

import { getAppCredentials } from "./github-app";
import { type AppCredentials, appJwt } from "./github-token";

// The repositories the Podded App sees in a GitHub installation (docs/specs/previews.md §8.2): only
// those can be picked for previews, since their pull requests are the only ones we hear of. Asked of
// GitHub when the Previews page loads, with a token limited to `metadata: read` that is used for
// these calls and dropped: never kept, logged or sent anywhere.

const GITHUB_API = "https://api.github.com";
const GITHUB_TIMEOUT_MS = 10_000;
const PER_PAGE = 100;
/** Well above what an installation has; past it the list stops rather than paging forever. */
const MAX_PAGES = 10;

const tokenAnswer = z.object({ token: z.string().min(1) });
const repositoriesAnswer = z.object({
  total_count: z.number().int().min(0),
  repositories: z.array(z.object({ full_name: z.string().regex(/^[^/\s]+\/[^/\s]+$/) })),
});

const headers = (authorization: string) => ({
  Accept: "application/vnd.github+json",
  "X-GitHub-Api-Version": "2022-11-28",
  Authorization: authorization,
});

async function repositoriesOf(
  installationId: number,
  credentials: AppCredentials,
  deps: { fetch: typeof fetch; now: () => Date },
): Promise<string[]> {
  const tokenResponse = await deps.fetch(
    `${GITHUB_API}/app/installations/${installationId}/access_tokens`,
    {
      method: "POST",
      headers: {
        ...headers(`Bearer ${appJwt(credentials, deps.now())}`),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ permissions: { metadata: "read" } }),
      signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS),
    },
  );
  const token = tokenAnswer.safeParse(await tokenResponse.json().catch(() => null));
  if (!tokenResponse.ok || !token.success) {
    throw new Error(`Could not get an installation token (${tokenResponse.status}).`);
  }

  const urls: string[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const response = await deps.fetch(
      `${GITHUB_API}/installation/repositories?per_page=${PER_PAGE}&page=${page}`,
      {
        headers: headers(`token ${token.data.token}`),
        signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS),
      },
    );
    const answer = repositoriesAnswer.safeParse(await response.json().catch(() => null));
    if (!response.ok || !answer.success) {
      throw new Error(`Could not list the installation's repositories (${response.status}).`);
    }
    urls.push(...answer.data.repositories.map((repo) => repoUrlOf(repo.full_name)));
    if (answer.data.repositories.length < PER_PAGE || urls.length >= answer.data.total_count) break;
  }
  return urls;
}

export type AppRepositories =
  | { status: "ok"; urls: string[] }
  /** The App's id or key is not set on this dashboard. */
  | { status: "not_configured" }
  /** GitHub could not be asked, or refused. */
  | { status: "failed" };

/**
 * The repositories the App sees across the given GitHub installations, as Contract 1 URLs
 * (`https://github.com/<owner>/<name>.git`, lowercase).
 */
export async function listAppRepositories(
  installationIds: readonly number[],
  deps: { credentials: AppCredentials | null; fetch: typeof fetch; now: () => Date } = {
    credentials: getAppCredentials(),
    fetch,
    now: () => new Date(),
  },
): Promise<AppRepositories> {
  const { credentials } = deps;
  if (!credentials) return { status: "not_configured" };
  try {
    const lists = await Promise.all(
      installationIds.map((id) => repositoriesOf(id, credentials, deps)),
    );
    return { status: "ok", urls: [...new Set(lists.flat())] };
  } catch (error) {
    // Our own words only: GitHub's answer could name repositories.
    console.error(
      "Listing the App's repositories failed:",
      error instanceof Error ? error.message : typeof error,
    );
    return { status: "failed" };
  }
}
