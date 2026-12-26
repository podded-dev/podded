import { beforeEach, describe, expect, it } from "vitest";

import type { Previews } from "@/lib/contracts";
import { type PreviewRow, wantedPreviews } from "@/lib/previews";
import installationDeleted from "@/test/github/installation.deleted.json";
import repositoriesRemoved from "@/test/github/installation_repositories.removed.json";
import opened from "@/test/github/pull_request.opened.json";

import { applyGitHubEvent, type PreviewEventStore, type UpsertPreview } from "./github-events";
import { extractGitHubEvent } from "./github-webhook";

const ORG = "0b6ac2f4-3b7e-4d7c-8d2c-5a1f0e7b9c11";
const OTHER_ORG = "1c7bd3a5-4c8f-4e8d-9e3d-6b2a1f8c0d22";
const MACHINE = "2d8ce4b6-5d9a-4f9e-8f4e-7c3b2a9d1e33";
const OTHER_MACHINE = "3e9df5c7-6eab-4a0f-9a5f-8d4c3b0e2f44";
const GH_ROW = "4fa0e6d8-7fbc-4b1a-8b6a-9e5d4c1f3a55";
const NOW = new Date("2026-12-01T12:00:00Z");

const PREVIEWS: Previews = {
  domain: "acme-previews.com",
  maxRunning: 3,
  ttlDays: 7,
  repos: [{ url: "https://github.com/acme/api.git", role: "backend" }],
};

type Row = PreviewRow & {
  installation_id: string;
  github_installation_id: string;
  title: string;
  updated_at: string;
};

/**
 * The database as the processor sees it, in memory. Its upsert keeps the rules of upsert_preview
 * (tested against Postgres in supabase/tests/previews.test.sql).
 */
class FakeStore implements PreviewEventStore {
  github = new Map<number, { id: string; orgId: string; suspendedAt: string | null }>([
    [4242, { id: GH_ROW, orgId: ORG, suspendedAt: null }],
  ]);
  settings = new Map<string, { installationId: string; previews: Previews | undefined }[]>([
    [
      ORG,
      [
        { installationId: MACHINE, previews: PREVIEWS },
        { installationId: OTHER_MACHINE, previews: undefined },
      ],
    ],
  ]);
  rows: Row[] = [];
  takenHostnames = new Set<string>();
  upserts: UpsertPreview[] = [];

  async findGitHubInstallation(installationId: number) {
    const row = this.github.get(installationId);
    return row ? { id: row.id, orgId: row.orgId } : null;
  }
  async previewSettings(orgId: string) {
    return this.settings.get(orgId) ?? [];
  }
  async upsertPreview(input: UpsertPreview) {
    this.upserts.push(input);
    const row = this.rows.find(
      (r) =>
        r.installation_id === input.installationId &&
        r.repo_url === input.repoUrl &&
        r.pr_number === input.number,
    );
    if (!row) {
      if (
        this.takenHostnames.has(input.hostname) ||
        this.rows.some((r) => r.hostname === input.hostname)
      ) {
        return "hostname_taken" as const;
      }
      this.rows.push({
        id: input.id,
        installation_id: input.installationId,
        github_installation_id: input.githubInstallationId,
        repo_url: input.repoUrl,
        pr_number: input.number,
        title: input.title,
        head_sha: input.headSha,
        generation: 1,
        hostname: input.hostname,
        pr_state: "open",
        stopped_by_user: false,
        last_push_at: input.pushedAt,
        suspended: false,
        updated_at: input.updatedAt,
      });
      return "ok" as const;
    }
    if (row.updated_at > input.updatedAt) return "ok" as const;
    row.updated_at = input.updatedAt;
    const pushed = row.head_sha !== input.headSha || row.pr_state !== "open";
    if (pushed) {
      row.generation += 1;
      row.last_push_at = input.pushedAt;
    }
    if (row.head_sha !== input.headSha) row.stopped_by_user = false;
    Object.assign(row, { head_sha: input.headSha, title: input.title, pr_state: "open" });
    return "ok" as const;
  }
  async setPullRequestState(
    githubInstallationId: string,
    repoUrl: string,
    number: number,
    state: "draft" | "closed",
    title: string,
    at: string,
  ) {
    for (const row of this.rows) {
      if (
        row.github_installation_id === githubInstallationId &&
        row.repo_url === repoUrl &&
        row.pr_number === number &&
        row.updated_at <= at
      ) {
        Object.assign(row, { pr_state: state, title, updated_at: at });
      }
    }
  }
  async closeRepositories(githubInstallationId: string, repoUrls: string[]) {
    for (const row of this.rows) {
      if (row.github_installation_id === githubInstallationId && repoUrls.includes(row.repo_url)) {
        row.pr_state = "closed";
      }
    }
  }
  async deleteGitHubInstallation(installationId: number) {
    const gh = this.github.get(installationId);
    this.github.delete(installationId);
    this.rows = this.rows.filter((row) => row.github_installation_id !== gh?.id);
  }
  async setSuspended(installationId: number, at: string | null) {
    const gh = this.github.get(installationId);
    if (gh) gh.suspendedAt = at;
    for (const row of this.rows)
      if (row.github_installation_id === gh?.id) row.suspended = at !== null;
  }
}

let store: FakeStore;
let ids: number;
const deps = () => ({
  store,
  now: () => NOW,
  newId: () => `pv${String(++ids).padStart(10, "0")}`,
  suffix: () => "1f",
});

/** Sends a recorded payload, changed, through extraction and processing, as the webhook does. */
async function send(name: string, payload: object) {
  const event = extractGitHubEvent(name, payload);
  if (event) await applyGitHubEvent(event, deps());
}
const pullRequest = (action: string, changes: Record<string, unknown> = {}) => ({
  ...opened,
  action,
  pull_request: { ...opened.pull_request, ...changes },
});
const wanted = () =>
  wantedPreviews(
    store.rows.filter((row) => row.installation_id === MACHINE),
    PREVIEWS,
    NOW,
  ).previews;

beforeEach(() => {
  store = new FakeStore();
  ids = 0;
});

describe("a pull request's life", () => {
  it("opened: one preview, wanted, generation 1, on the installation whose settings list the repository", async () => {
    await send("pull_request", opened);
    expect(store.upserts).toEqual([
      {
        id: "pv0000000001",
        installationId: MACHINE,
        githubInstallationId: GH_ROW,
        repoUrl: "https://github.com/acme/api.git",
        number: 42,
        title: "Add the login page",
        headBranch: "feature/login",
        headSha: "4f1c0e2a9b7d6c5e4f3a2b1c0d9e8f7a6b5c4d3e",
        hostname: "pr-42-api.acme-previews.com",
        openedAt: "2026-12-01T10:00:00Z",
        pushedAt: "2026-12-01T10:00:00Z",
        updatedAt: "2026-12-01T10:00:00Z",
      },
    ]);
    expect(wanted()).toEqual([
      {
        id: "pv0000000001",
        repo: "https://github.com/acme/api.git",
        pr: 42,
        sha: "4f1c0e2a9b7d6c5e4f3a2b1c0d9e8f7a6b5c4d3e",
        generation: 1,
        hostname: "pr-42-api.acme-previews.com",
      },
    ]);
  });

  it("push: a new generation of the same preview, with the new commit", async () => {
    await send("pull_request", opened);
    await send(
      "pull_request",
      pullRequest("synchronize", {
        head: { ...opened.pull_request.head, sha: "b".repeat(40) },
        updated_at: "2026-12-01T11:00:00Z",
      }),
    );
    expect(wanted()).toMatchObject([{ id: "pv0000000001", sha: "b".repeat(40), generation: 2 }]);
  });

  it("a redelivered or edited event keeps the generation", async () => {
    await send("pull_request", opened);
    await send("pull_request", pullRequest("edited", { title: "Login, take two" }));
    expect(wanted()).toMatchObject([{ generation: 1 }]);
    expect(store.rows[0].title).toBe("Login, take two");
  });

  it("closed or merged: no longer wanted", async () => {
    await send("pull_request", opened);
    await send("pull_request", pullRequest("closed", { state: "closed", merged: true }));
    expect(wanted()).toEqual([]);
    expect(store.rows[0].pr_state).toBe("closed");
  });

  it("converted to draft: no longer wanted; ready for review: wanted again", async () => {
    await send("pull_request", opened);
    await send("pull_request", pullRequest("converted_to_draft", { draft: true }));
    expect(wanted()).toEqual([]);
    await send("pull_request", pullRequest("ready_for_review"));
    expect(wanted()).toMatchObject([{ id: "pv0000000001", generation: 2 }]);
  });

  it("a push to a closed pull request does not bring it back", async () => {
    await send("pull_request", opened);
    await send("pull_request", pullRequest("closed", { state: "closed" }));
    await send("pull_request", pullRequest("synchronize", { state: "closed" }));
    expect(wanted()).toEqual([]);
  });
});

describe("events delivered late or out of order", () => {
  const push = pullRequest("synchronize", {
    head: { ...opened.pull_request.head, sha: "b".repeat(40) },
    updated_at: "2026-12-01T11:00:00Z",
  });

  it("an older push never takes a preview back to an older commit", async () => {
    await send("pull_request", opened);
    await send("pull_request", push);
    await send("pull_request", pullRequest("edited", { title: "Old title" }));
    expect(wanted()).toMatchObject([{ sha: "b".repeat(40), generation: 2 }]);
    expect(store.rows[0].title).toBe("Add the login page");
  });

  it("an older opened never brings back a closed pull request", async () => {
    await send("pull_request", opened);
    await send(
      "pull_request",
      pullRequest("closed", { state: "closed", updated_at: "2026-12-01T12:00:00Z" }),
    );
    await send("pull_request", push);
    expect(wanted()).toEqual([]);
  });

  it("an older closed never closes a pull request reopened since", async () => {
    await send("pull_request", opened);
    await send("pull_request", push);
    await send(
      "pull_request",
      pullRequest("closed", { state: "closed", updated_at: "2026-12-01T10:30:00Z" }),
    );
    expect(wanted()).toHaveLength(1);
  });
});

describe("repository URLs", () => {
  it("match the settings in any case, and the agent gets the settings' spelling", async () => {
    const repos = [{ url: "https://github.com/Acme/API.git", role: "backend" }];
    store.settings.set(ORG, [{ installationId: MACHINE, previews: { ...PREVIEWS, repos } }]);
    await send("pull_request", opened);
    const rows = store.rows.filter((row) => row.installation_id === MACHINE);
    expect(wantedPreviews(rows, { ...PREVIEWS, repos }, NOW).previews).toMatchObject([
      { repo: "https://github.com/Acme/API.git" },
    ]);
  });
});

describe("what gets no preview", () => {
  it("a draft", async () => {
    await send("pull_request", pullRequest("opened", { draft: true }));
    expect(store.rows).toEqual([]);
  });

  it("a bot's pull request", async () => {
    await send(
      "pull_request",
      pullRequest("opened", { user: { login: "renovate[bot]", type: "Bot" } }),
    );
    expect(store.rows).toEqual([]);
  });

  it("a pull request from a fork", async () => {
    await send(
      "pull_request",
      pullRequest("opened", {
        head: {
          ...opened.pull_request.head,
          repo: { ...opened.pull_request.head.repo, full_name: "mallory/api" },
        },
      }),
    );
    expect(store.rows).toEqual([]);
  });

  it("a GitHub installation connected to no organization", async () => {
    store.github.clear();
    await send("pull_request", opened);
    expect(store.rows).toEqual([]);
  });

  it("a repository no installation's settings list", async () => {
    store.settings.set(ORG, [{ installationId: MACHINE, previews: { ...PREVIEWS, repos: [] } }]);
    await send("pull_request", opened);
    expect(store.rows).toEqual([]);
  });

  it("a repository listed by two installations of the organization (ambiguous)", async () => {
    store.settings.set(ORG, [
      { installationId: MACHINE, previews: PREVIEWS },
      { installationId: OTHER_MACHINE, previews: PREVIEWS },
    ]);
    await send("pull_request", opened);
    expect(store.rows).toEqual([]);
  });

  it("only looks at the organization the GitHub installation is connected to", async () => {
    store.github.set(4242, { id: GH_ROW, orgId: OTHER_ORG, suspendedAt: null });
    await send("pull_request", opened);
    expect(store.rows).toEqual([]);
  });
});

describe("hostnames", () => {
  it("adds -<2 hex> when another pull request of the installation has the label", async () => {
    store.takenHostnames.add("pr-42-api.acme-previews.com");
    await send("pull_request", opened);
    expect(store.rows[0].hostname).toBe("pr-42-api-1f.acme-previews.com");
  });

  it("gives up rather than looping when every hostname is taken", async () => {
    store.takenHostnames.add("pr-42-api.acme-previews.com").add("pr-42-api-1f.acme-previews.com");
    await expect(send("pull_request", opened)).rejects.toThrow();
  });
});

describe("installations", () => {
  it("uninstalled: the GitHub installation and its previews are gone", async () => {
    await send("pull_request", opened);
    await send("installation", installationDeleted);
    expect(store.github.has(4242)).toBe(false);
    expect(wanted()).toEqual([]);
  });

  it("suspended, then unsuspended: not wanted, then wanted again", async () => {
    await send("pull_request", opened);
    await send("installation", { ...installationDeleted, action: "suspend" });
    expect(store.github.get(4242)?.suspendedAt).toBe(NOW.toISOString());
    expect(wanted()).toEqual([]);
    await send("installation", { ...installationDeleted, action: "unsuspend" });
    expect(wanted()).toHaveLength(1);
  });

  it("events while suspended still apply, so nothing stale comes back on unsuspend", async () => {
    await send("pull_request", opened);
    await send("installation", { ...installationDeleted, action: "suspend" });
    await send(
      "pull_request",
      pullRequest("closed", { state: "closed", updated_at: "2026-12-01T11:00:00Z" }),
    );
    await send("installation", { ...installationDeleted, action: "unsuspend" });
    expect(wanted()).toEqual([]);
  });

  it("a repository removed from the installation: its previews are not wanted", async () => {
    await send("pull_request", opened);
    await send("installation_repositories", repositoriesRemoved);
    expect(wanted()).toEqual([]);
  });
});
