import { beforeEach, describe, expect, it, vi } from "vitest";

import type { PreviewsResponse } from "@/lib/contracts";

import {
  createGitHubDeployments,
  type DeploymentPreview,
  type DeploymentStore,
  syncAllDeployments,
  syncDeployments,
} from "./github-deployments";

const INSTALLATION = "6f1c2b9e-0000-4000-8000-000000000001";
const TOKEN = "ghs_secret_installation_token";
const SHA = "4f1c0e2a9b7d6c5e4f3a2b1c0d9e8f7a6b5c4d3e";
const HOSTNAME = "pr-42-api.acme-previews.com";

class FakeStore implements DeploymentStore {
  rows = new Map<string, DeploymentPreview>();
  wantedIds = new Set<string>();
  claims = new Map<string, Date>();
  recorded: unknown[] = [];

  async installationsToSync() {
    return [INSTALLATION];
  }
  async previews() {
    return [...this.rows.values()].map((row) => ({ ...row }));
  }
  async wanted(): Promise<PreviewsResponse> {
    return {
      previews: [...this.wantedIds].map((id) => {
        const row = this.rows.get(id)!;
        return {
          id,
          repo: "https://github.com/acme/api.git",
          pr: row.prNumber,
          sha: row.headSha,
          generation: row.generation,
          hostname: HOSTNAME,
        };
      }),
    };
  }
  async claim(id: string, posted: string | null, now: Date, until: Date) {
    const held = this.claims.get(id);
    if (this.rows.get(id)!.posted !== posted || (held && held > now)) return false;
    this.claims.set(id, until);
    return true;
  }
  async record(id: string, posted: string, deploymentId: number) {
    this.recorded.push([id, posted, deploymentId]);
    Object.assign(this.rows.get(id)!, { posted, deploymentId });
    this.claims.delete(id);
  }
  async release(id: string) {
    this.claims.delete(id);
  }
}

/** GitHub's REST API for deployments, as far as previews use it. */
class FakeGitHub {
  calls: { method: string; path: string; body: Record<string, unknown> }[] = [];
  failNext = 0;
  private nextId = 100;

  fetch = vi.fn<typeof fetch>(async (input, init) => {
    const path = new URL(String(input)).pathname;
    const body = JSON.parse(String(init?.body ?? "{}"));
    this.calls.push({ method: init?.method ?? "GET", path, body });
    if (this.failNext > 0) {
      this.failNext--;
      return new Response(JSON.stringify({ message: "rate limited" }), { status: 403 });
    }
    if (path.endsWith("/deployments")) {
      return new Response(JSON.stringify({ id: this.nextId++ }), { status: 201 });
    }
    return new Response(JSON.stringify({ id: 1 }), { status: 201 });
  });

  statuses = () =>
    this.calls
      .filter((call) => call.path.endsWith("/statuses"))
      .map((call) => `${call.path.split("/")[5]}:${call.body.state}`);
}

let store: FakeStore;
let github: FakeGitHub;
const tokenFor = vi.fn(async () => TOKEN);
let now: Date;
const deps = () => ({
  store,
  github: createGitHubDeployments({ tokenFor }, github.fetch),
  now: () => now,
});

function openPullRequest(fields: Partial<DeploymentPreview> = {}) {
  store.rows.set("pv3k9q2m7x", {
    id: "pv3k9q2m7x",
    githubInstallationId: 4242,
    repo: "acme/api",
    prNumber: 42,
    headSha: SHA,
    generation: 1,
    deploymentId: null,
    posted: null,
    agentState: null,
    agentGeneration: null,
    agentReason: null,
    agentStep: null,
    ...fields,
  });
  store.wantedIds.add("pv3k9q2m7x");
}
const preview = () => store.rows.get("pv3k9q2m7x")!;
const report = (fields: Partial<DeploymentPreview>) => Object.assign(preview(), fields);

beforeEach(() => {
  store = new FakeStore();
  github = new FakeGitHub();
  tokenFor.mockClear();
  now = new Date("2026-12-10T12:00:00Z");
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("syncDeployments", () => {
  it("creates the deployment of a wanted preview and marks it in progress", async () => {
    openPullRequest();
    await syncDeployments(INSTALLATION, deps());

    expect(github.calls[0]).toEqual({
      method: "POST",
      path: "/repos/acme/api/deployments",
      body: {
        ref: SHA,
        environment: "preview/pr-42",
        transient_environment: true,
        production_environment: false,
        auto_merge: false,
        required_contexts: [],
        description: "Podded preview",
      },
    });
    expect(github.calls[1]).toEqual({
      method: "POST",
      path: "/repos/acme/api/deployments/100/statuses",
      body: { state: "in_progress", description: "Starting the preview" },
    });
    expect(preview()).toMatchObject({ deploymentId: 100, posted: "1:in_progress" });
    expect(tokenFor).toHaveBeenCalledWith(4242, "acme/api");
  });

  it("follows a preview from open to running, a push, and close, each status once", async () => {
    openPullRequest();
    await syncDeployments(INSTALLATION, deps());
    await syncDeployments(INSTALLATION, deps());

    report({ agentState: "running", agentGeneration: 1 });
    await syncDeployments(INSTALLATION, deps());
    await syncDeployments(INSTALLATION, deps());
    expect(github.calls.at(-1)!.body).toEqual({
      state: "success",
      environment_url: `https://${HOSTNAME}`,
      log_url: "https://logs-pr-42-api.acme-previews.com",
      description: "Preview running",
    });

    report({ generation: 2, headSha: "a".repeat(40) });
    await syncDeployments(INSTALLATION, deps());

    store.wantedIds.clear();
    await syncDeployments(INSTALLATION, deps());
    await syncDeployments(INSTALLATION, deps());

    expect(github.statuses()).toEqual([
      "100:in_progress",
      "100:success",
      "101:in_progress",
      "101:inactive",
    ]);
    expect(github.calls.filter((call) => call.path.endsWith("/deployments"))).toHaveLength(2);
    expect(preview()).toMatchObject({ deploymentId: 101, posted: "2:inactive" });
  });

  it("posts failure with the reason when the agent reports the preview failed", async () => {
    openPullRequest({ deploymentId: 100, posted: "1:in_progress" });
    report({ agentState: "failed", agentGeneration: 1, agentReason: "no_config" });
    await syncDeployments(INSTALLATION, deps());

    expect(github.calls).toEqual([
      {
        method: "POST",
        path: "/repos/acme/api/deployments/100/statuses",
        body: {
          state: "failure",
          log_url: "https://logs-pr-42-api.acme-previews.com",
          description: "No podded.yaml",
        },
      },
    ]);
  });

  it("leaves a refused call for the next sweep, which sends it", async () => {
    openPullRequest({ deploymentId: 100, posted: "1:in_progress" });
    report({ agentState: "running", agentGeneration: 1 });
    github.failNext = 1;

    await syncDeployments(INSTALLATION, deps());
    expect(preview().posted).toBe("1:in_progress");

    await syncAllDeployments(deps());
    expect(github.statuses()).toEqual(["100:success", "100:success"]);
    expect(preview().posted).toBe("1:success");
  });

  it("keeps going with the other previews when one call fails", async () => {
    openPullRequest();
    store.rows.set("pvsecond0001", { ...preview(), id: "pvsecond0001", prNumber: 43 });
    store.wantedIds.add("pvsecond0001");
    github.failNext = 1;

    await syncDeployments(INSTALLATION, deps());
    expect(store.rows.get("pvsecond0001")!.posted).toBe("1:in_progress");
    expect(preview().posted).toBeNull();
  });

  it("does not post again when another sync recorded the call first", async () => {
    openPullRequest({ deploymentId: 100, posted: "1:in_progress" });
    report({ agentState: "running", agentGeneration: 1 });
    const previews = store.previews.bind(store);
    store.previews = async () => {
      const read = await previews();
      preview().posted = "1:success";
      return read;
    };

    await syncDeployments(INSTALLATION, deps());
    expect(github.calls).toEqual([]);
  });

  it("creates one deployment when two syncs run at the same time", async () => {
    openPullRequest();
    await Promise.all([
      syncDeployments(INSTALLATION, deps()),
      syncDeployments(INSTALLATION, deps()),
    ]);
    expect(github.calls.filter((call) => call.path.endsWith("/deployments"))).toHaveLength(1);
    expect(github.statuses()).toEqual(["100:in_progress"]);
  });

  it("releases its claim when GitHub refuses, so the next sync tries at once", async () => {
    openPullRequest();
    github.failNext = 1;
    await syncDeployments(INSTALLATION, deps());
    await syncDeployments(INSTALLATION, deps());
    expect(preview()).toMatchObject({ deploymentId: 100, posted: "1:in_progress" });
  });

  it("takes over a claim left by a sync that stopped, once it runs out", async () => {
    openPullRequest();
    store.claims.set("pv3k9q2m7x", new Date(now.getTime() + 60_000));

    await syncDeployments(INSTALLATION, deps());
    expect(github.calls).toEqual([]);

    now = new Date(now.getTime() + 61_000);
    await syncDeployments(INSTALLATION, deps());
    expect(preview().posted).toBe("1:in_progress");
  });

  it("sends the token to GitHub only, never to the store", async () => {
    openPullRequest();
    await syncDeployments(INSTALLATION, deps());

    for (const [, init] of github.fetch.mock.calls) {
      expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${TOKEN}`);
    }
    expect(JSON.stringify(store.recorded)).not.toContain(TOKEN);
    expect(JSON.stringify([...store.rows.values()])).not.toContain(TOKEN);
  });
});
