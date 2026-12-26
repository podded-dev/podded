import { createHmac } from "node:crypto";

import { describe, expect, it } from "vitest";

import installationDeleted from "@/test/github/installation.deleted.json";
import repositoriesRemoved from "@/test/github/installation_repositories.removed.json";
import opened from "@/test/github/pull_request.opened.json";

import { extractGitHubEvent, verifySignature } from "./github-webhook";

const SECRET = "whsec-test-0123456789";
const sign = (body: string, secret = SECRET) =>
  `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;

/** The recorded payload with changes to its pull request. */
function pullRequest(action: string, changes: Record<string, unknown> = {}) {
  return { ...opened, action, pull_request: { ...opened.pull_request, ...changes } };
}

describe("verifySignature", () => {
  const body = JSON.stringify(opened);

  it("accepts GitHub's sha256 HMAC of the raw body", () => {
    expect(verifySignature(SECRET, body, sign(body))).toBe(true);
  });

  it.each([
    ["another secret", sign(body, "other")],
    ["another body", sign(body + " ")],
    ["no header", null],
    ["the old sha1 header", `sha1=${createHmac("sha1", SECRET).update(body).digest("hex")}`],
    ["a cut signature", sign(body).slice(0, -2)],
    ["not hex", "sha256=" + "z".repeat(64)],
  ])("refuses %s", (_name, header) => {
    expect(verifySignature(SECRET, body, header)).toBe(false);
  });
});

describe("extractGitHubEvent: pull_request", () => {
  it("keeps the fields of §4.2 and nothing else", () => {
    const event = extractGitHubEvent("pull_request", opened);
    expect(event).toEqual({
      kind: "pull_request",
      installationId: 4242,
      repoUrl: "https://github.com/acme/api.git",
      number: 42,
      title: "Add the login page",
      headBranch: "feature/login",
      headSha: "4f1c0e2a9b7d6c5e4f3a2b1c0d9e8f7a6b5c4d3e",
      state: "open",
      openedAt: "2026-12-01T10:00:00Z",
      updatedAt: "2026-12-01T10:00:00Z",
    });
    // Nothing of the author, description, reviewers, labels or the organization survives.
    const kept = JSON.stringify(event);
    for (const secret of ["SECRET", "jane-dev", "john-reviewer", "acme-bank", "MEMBER"]) {
      expect(kept).not.toContain(secret);
    }
  });

  it.each(["opened", "reopened", "ready_for_review", "synchronize", "edited"])(
    "reads %s as the pull request as it is now",
    (action) => {
      expect(extractGitHubEvent("pull_request", pullRequest(action))).toMatchObject({
        kind: "pull_request",
        state: "open",
      });
    },
  );

  it("reads a draft as a draft, whatever the action", () => {
    expect(
      extractGitHubEvent("pull_request", pullRequest("opened", { draft: true })),
    ).toMatchObject({ state: "draft" });
    expect(
      extractGitHubEvent("pull_request", pullRequest("converted_to_draft", { draft: true })),
    ).toMatchObject({ state: "draft" });
  });

  it("reads a closed or merged pull request as closed", () => {
    const closed = pullRequest("closed", {
      state: "closed",
      merged: true,
      closed_at: "2026-12-02T09:00:00Z",
    });
    expect(extractGitHubEvent("pull_request", closed)).toMatchObject({ state: "closed" });
  });

  it("drops a pull request opened by a bot", () => {
    const bot = pullRequest("opened", {
      user: { login: "dependabot[bot]", id: 49699333, type: "Bot" },
    });
    expect(extractGitHubEvent("pull_request", bot)).toBeNull();
  });

  it("drops a pull request from a fork", () => {
    const fork = pullRequest("opened", {
      head: {
        ...opened.pull_request.head,
        repo: { ...opened.pull_request.head.repo, full_name: "mallory/API", fork: true },
      },
    });
    expect(extractGitHubEvent("pull_request", fork)).toBeNull();
  });

  it("drops a pull request whose fork was deleted (no head repository)", () => {
    const gone = pullRequest("closed", { head: { ...opened.pull_request.head, repo: null } });
    expect(extractGitHubEvent("pull_request", gone)).toBeNull();
  });

  it.each(["assigned", "labeled", "review_requested", "auto_merge_enabled"])(
    "drops %s: it changes nothing a preview depends on",
    (action) => {
      expect(extractGitHubEvent("pull_request", pullRequest(action))).toBeNull();
    },
  );

  it("drops what does not look like GitHub's payload", () => {
    expect(extractGitHubEvent("pull_request", { action: "opened" })).toBeNull();
    expect(
      extractGitHubEvent("pull_request", pullRequest("opened", { head: { sha: "x" } })),
    ).toBeNull();
  });

  it("cuts a title over 300 characters", () => {
    const long = pullRequest("edited", { title: "t".repeat(400) });
    expect(extractGitHubEvent("pull_request", long)).toMatchObject({ title: "t".repeat(300) });
  });
});

describe("extractGitHubEvent: installations", () => {
  it("reads an uninstall", () => {
    expect(extractGitHubEvent("installation", installationDeleted)).toEqual({
      kind: "installation",
      action: "deleted",
      installationId: 4242,
    });
  });

  it.each(["suspend", "unsuspend"])("reads %s", (action) => {
    expect(extractGitHubEvent("installation", { ...installationDeleted, action })).toEqual({
      kind: "installation",
      action,
      installationId: 4242,
    });
  });

  it("drops a new installation: the connect flow records those", () => {
    expect(
      extractGitHubEvent("installation", { ...installationDeleted, action: "created" }),
    ).toBeNull();
  });

  it("reads repositories removed from the installation, as repository URLs", () => {
    expect(extractGitHubEvent("installation_repositories", repositoriesRemoved)).toEqual({
      kind: "repositories_removed",
      installationId: 4242,
      repoUrls: ["https://github.com/acme/api.git"],
    });
  });

  it("drops repositories added", () => {
    expect(
      extractGitHubEvent("installation_repositories", { ...repositoriesRemoved, action: "added" }),
    ).toBeNull();
  });
});

describe("extractGitHubEvent: anything else", () => {
  it.each(["ping", "push", "issues", "check_run"])("drops %s", (name) => {
    expect(extractGitHubEvent(name, opened)).toBeNull();
  });
});
