import { describe, expect, it } from "vitest";

import type { Previews } from "@/lib/contracts";

import { listPreviews, type PreviewListRow, tunnelState } from "./preview-list";

const NOW = new Date("2026-12-03T12:00:00Z");
const SHA = "4f1c0e2a9b7d6c5e4f3a2b1c0d9e8f7a6b5c4d3e";

const SETTINGS: Previews = {
  domain: "acme-previews.com",
  maxRunning: 2,
  ttlDays: 7,
  repos: [{ url: "https://github.com/acme/api.git", role: "backend" }],
};

function row(overrides: Partial<PreviewListRow> = {}): PreviewListRow {
  return {
    id: "pvaaaaaaaaaa",
    repo_url: "https://github.com/acme/api.git",
    pr_number: 42,
    pr_title: "Add invoices",
    head_branch: "feat/invoices",
    head_sha: SHA,
    generation: 3,
    hostname: "pr-42-api.acme-previews.com",
    pr_state: "open",
    stopped_by_user: false,
    opened_at: "2026-12-01T09:00:00Z",
    last_push_at: "2026-12-03T10:00:00Z",
    suspended: false,
    agent_state: null,
    agent_reason: null,
    agent_step: null,
    agent_generation: null,
    ...overrides,
  };
}

const only = (r: PreviewListRow, settings: Previews | undefined = SETTINGS) =>
  listPreviews([r], settings, NOW)[0];

describe("listPreviews", () => {
  it("shows a wanted preview the agent has not picked up yet as starting", () => {
    expect(only(row()).state).toBe("starting");
  });

  it("shows what the agent reported for the current generation", () => {
    expect(only(row({ agent_state: "running", agent_generation: 3 })).state).toBe("running");
  });

  it("shows starting while the agent's report is about an older generation", () => {
    const preview = only(
      row({ agent_state: "failed", agent_reason: "start_failed", agent_generation: 2 }),
    );
    expect(preview.state).toBe("starting");
    expect(preview.reason).toBeNull();
  });

  it("shows a failure with its reason and the setup step", () => {
    const preview = only(
      row({
        agent_state: "failed",
        agent_reason: "setup_failed",
        agent_step: 2,
        agent_generation: 3,
      }),
    );
    expect(preview).toMatchObject({ state: "failed", reason: "setup_failed", step: 2 });
  });

  it("keeps the reason of a preview that runs but cannot be reached", () => {
    const preview = only(
      row({ agent_state: "running", agent_reason: "tunnel_missing", agent_generation: 3 }),
    );
    expect(preview).toMatchObject({ state: "running", reason: "tunnel_missing" });
  });

  it("shows open pull requests beyond maxRunning as queued", () => {
    const states = listPreviews(
      [
        row({
          id: "pvaaaaaaaaa1",
          pr_number: 1,
          hostname: "pr-1-api.acme-previews.com",
          last_push_at: "2026-12-03T11:00:00Z",
        }),
        row({
          id: "pvaaaaaaaaa2",
          pr_number: 2,
          hostname: "pr-2-api.acme-previews.com",
          last_push_at: "2026-12-03T10:00:00Z",
        }),
        row({
          id: "pvaaaaaaaaa3",
          pr_number: 3,
          hostname: "pr-3-api.acme-previews.com",
          last_push_at: "2026-12-03T09:00:00Z",
        }),
      ],
      SETTINGS,
      NOW,
    ).map((preview) => [preview.prNumber, preview.state]);
    expect(states).toEqual([
      [1, "starting"],
      [2, "starting"],
      [3, "queued"],
    ]);
  });

  it("shows a preview without a push for ttlDays as expired", () => {
    expect(only(row({ last_push_at: "2026-11-25T12:00:00Z" })).state).toBe("expired");
  });

  it("shows a preview a user stopped as stopped", () => {
    expect(only(row({ stopped_by_user: true })).state).toBe("stopped");
  });

  it("shows a closed or draft pull request as closed", () => {
    expect(only(row({ pr_state: "closed" })).state).toBe("closed");
    expect(only(row({ pr_state: "draft" })).state).toBe("closed");
  });

  it("tells a draft from a closed pull request", () => {
    expect(only(row({ pr_state: "draft" })).note).toBe("draft");
    expect(only(row({ pr_state: "closed" })).note).toBeNull();
  });

  it("tells why a preview is stopped when no user stopped it", () => {
    expect(only(row({ stopped_by_user: true })).note).toBeNull();
    expect(only(row(), { ...SETTINGS, repos: [] }).note).toBe("repo_off");
    expect(only(row({ suspended: true })).note).toBe("github_off");
  });

  it("shows a preview whose repository previews no longer cover as stopped", () => {
    expect(only(row(), { ...SETTINGS, repos: [] }).state).toBe("stopped");
    expect(listPreviews([row()], undefined, NOW)[0].state).toBe("stopped");
  });

  it("gives the link only while running, and the logs once the agent runs it", () => {
    expect(only(row())).toMatchObject({ url: null, logsUrl: null });
    expect(only(row({ agent_state: "starting", agent_generation: 3 }))).toMatchObject({
      url: null,
      logsUrl: "https://logs-pr-42-api.acme-previews.com",
    });
    expect(only(row({ agent_state: "running", agent_generation: 3 }))).toMatchObject({
      url: "https://pr-42-api.acme-previews.com",
      logsUrl: "https://logs-pr-42-api.acme-previews.com",
    });
  });

  it("names the repository, links the pull request and shortens the commit", () => {
    expect(only(row())).toMatchObject({
      repo: "acme/api",
      prUrl: "https://github.com/acme/api/pull/42",
      shortSha: "4f1c0e2",
      title: "Add invoices",
      branch: "feat/invoices",
    });
  });

  it("offers Stop while a preview is wanted or queued, and Rebuild unless closed or expired", () => {
    const actions = (r: PreviewListRow) => {
      const { canRebuild, canStop } = only(r);
      return { canRebuild, canStop };
    };
    expect(actions(row())).toEqual({ canRebuild: true, canStop: true });
    expect(actions(row({ stopped_by_user: true }))).toEqual({ canRebuild: true, canStop: false });
    expect(actions(row({ pr_state: "closed" }))).toEqual({ canRebuild: false, canStop: false });
    expect(actions(row({ last_push_at: "2026-11-25T12:00:00Z" }))).toEqual({
      canRebuild: false,
      canStop: false,
    });
  });

  it("lists the most recently pushed first", () => {
    const ids = listPreviews(
      [
        row({ id: "pvold0000000", last_push_at: "2026-12-02T10:00:00Z", pr_state: "closed" }),
        row({ id: "pvnew0000000", pr_number: 43, hostname: "pr-43-api.acme-previews.com" }),
      ],
      SETTINGS,
      NOW,
    ).map((preview) => preview.id);
    expect(ids).toEqual(["pvnew0000000", "pvold0000000"]);
  });
});

describe("tunnelState", () => {
  const listed = (...rows: PreviewListRow[]) => listPreviews(rows, SETTINGS, NOW);

  it("is missing when the agent says a preview has no tunnel", () => {
    expect(
      tunnelState(
        listed(
          row({ agent_state: "running", agent_reason: "tunnel_missing", agent_generation: 3 }),
        ),
      ),
    ).toBe("missing");
  });

  it("is ok once a preview runs without that complaint", () => {
    expect(tunnelState(listed(row({ agent_state: "running", agent_generation: 3 })))).toBe("ok");
  });

  it("is unknown while no preview runs", () => {
    expect(tunnelState(listed(row()))).toBe("unknown");
    expect(tunnelState([])).toBe("unknown");
  });
});
