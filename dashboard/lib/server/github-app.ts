import "server-only";

import { z } from "zod";

import { type EnvSource, parseEnv } from "@/lib/env";

// The Podded GitHub App's settings (docs/specs/previews.md §4.1). Kept apart from the server's own
// environment: a dashboard without the App configured still runs, and only GitHub pages say so.
// The private key and the webhook secret are read by the code that uses them.

const nonEmpty = z.string().min(1, "is required");

const gitHubAppEnvSchema = z.object({
  // The App's URL name: github.com/apps/<slug>. "podded" in production, the dev App's elsewhere.
  GITHUB_APP_SLUG: z.string().regex(/^[a-z0-9][a-z0-9-]{0,99}$/, "is not an App slug"),
  GITHUB_APP_CLIENT_ID: nonEmpty,
  GITHUB_APP_CLIENT_SECRET: nonEmpty,
});

export type GitHubAppEnv = z.infer<typeof gitHubAppEnvSchema>;

const NAMES = Object.keys(gitHubAppEnvSchema.shape);

/** The App's settings, or null when none of them is set (the App is not configured here). */
export function parseGitHubAppEnv(source: EnvSource): GitHubAppEnv | null {
  if (NAMES.every((name) => !source[name])) return null;
  return parseEnv(gitHubAppEnvSchema, source);
}

export function getGitHubAppEnv(): GitHubAppEnv | null {
  return parseGitHubAppEnv(process.env);
}

/** Where an owner installs the App. GitHub sends `state` back to the setup URL unchanged. */
export function installUrl(env: GitHubAppEnv, state: string): string {
  return `https://github.com/apps/${env.GITHUB_APP_SLUG}/installations/new?state=${encodeURIComponent(state)}`;
}

/**
 * The secret GitHub signs the App's webhook deliveries with (`GITHUB_WEBHOOK_SECRET`), or null when
 * it is not set: the webhook then accepts nothing.
 */
export function getWebhookSecret(): string | null {
  return process.env.GITHUB_WEBHOOK_SECRET || null;
}

/**
 * The App's id and private key (`GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY`, PEM), which sign the
 * requests for installation tokens; null when either is not set: no deployment is posted. A key
 * written on one line with `\n` (as env files often hold it) is read as the PEM it stands for.
 */
export function getAppCredentials(): { appId: string; privateKey: string } | null {
  const appId = process.env.GITHUB_APP_ID;
  const privateKey = process.env.GITHUB_APP_PRIVATE_KEY;
  if (!appId || !privateKey) return null;
  return { appId, privateKey: privateKey.replace(/\\n/g, "\n") };
}
