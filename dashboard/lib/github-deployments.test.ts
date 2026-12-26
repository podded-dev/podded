import { describe, expect, it } from "vitest";

import { type DeploymentRow, nextDeploymentCall, postedAfter } from "./github-deployments";

const WANTED = { hostname: "pr-42-api.acme-previews.com" };

const row = (fields: Partial<DeploymentRow> = {}): DeploymentRow => ({
  generation: 1,
  deploymentId: null,
  posted: null,
  agentState: null,
  agentGeneration: null,
  agentReason: null,
  agentStep: null,
  ...fields,
});

describe("nextDeploymentCall", () => {
  it("creates a deployment for a wanted preview that has none", () => {
    expect(nextDeploymentCall(row(), WANTED)).toEqual({ kind: "create", generation: 1 });
  });

  it("posts in_progress once the deployment of the generation is created", () => {
    expect(nextDeploymentCall(row({ deploymentId: 7, posted: "1:pending" }), WANTED)).toEqual({
      kind: "status",
      deploymentId: 7,
      generation: 1,
      state: "in_progress",
      description: "Starting the preview",
    });
  });

  it("posts in_progress first even when the agent already reports the generation running", () => {
    const running = row({
      deploymentId: 7,
      posted: "1:pending",
      agentState: "running",
      agentGeneration: 1,
    });
    expect(nextDeploymentCall(running, WANTED)).toMatchObject({ state: "in_progress" });
  });

  it("posts nothing more while the preview is starting", () => {
    const starting = row({
      deploymentId: 7,
      posted: "1:in_progress",
      agentState: "starting",
      agentGeneration: 1,
    });
    expect(nextDeploymentCall(starting, WANTED)).toBeNull();
  });

  it("posts success with the preview's link and its logs once it runs", () => {
    const running = row({
      deploymentId: 7,
      posted: "1:in_progress",
      agentState: "running",
      agentGeneration: 1,
    });
    expect(nextDeploymentCall(running, WANTED)).toEqual({
      kind: "status",
      deploymentId: 7,
      generation: 1,
      state: "success",
      environmentUrl: "https://pr-42-api.acme-previews.com",
      logUrl: "https://logs-pr-42-api.acme-previews.com",
      description: "Preview running",
    });
  });

  it("posts success once only", () => {
    const running = row({
      deploymentId: 7,
      posted: "1:success",
      agentState: "running",
      agentGeneration: 1,
    });
    expect(nextDeploymentCall(running, WANTED)).toBeNull();
  });

  it("posts failure with the logs and a sentence for the reason", () => {
    const failed = row({
      deploymentId: 7,
      posted: "1:in_progress",
      agentState: "failed",
      agentGeneration: 1,
      agentReason: "setup_failed",
      agentStep: 2,
    });
    expect(nextDeploymentCall(failed, WANTED)).toEqual({
      kind: "status",
      deploymentId: 7,
      generation: 1,
      state: "failure",
      logUrl: "https://logs-pr-42-api.acme-previews.com",
      description: "Setup command 2 failed",
    });
  });

  it("says a missing podded.yaml in the words of the spec", () => {
    const failed = row({
      deploymentId: 7,
      posted: "1:in_progress",
      agentState: "failed",
      agentGeneration: 1,
      agentReason: "no_config",
    });
    expect(nextDeploymentCall(failed, WANTED)).toMatchObject({ description: "No podded.yaml" });
  });

  it("never marks a newer generation from a report about an older one", () => {
    const stale = row({
      generation: 2,
      deploymentId: 8,
      posted: "2:in_progress",
      agentState: "running",
      agentGeneration: 1,
    });
    expect(nextDeploymentCall(stale, WANTED)).toBeNull();
  });

  it("does not go back to in_progress once the generation succeeded or failed", () => {
    const restarting = row({
      deploymentId: 7,
      posted: "1:success",
      agentState: "starting",
      agentGeneration: 1,
    });
    expect(nextDeploymentCall(restarting, WANTED)).toBeNull();
  });

  it("creates a new deployment for a new generation (a push)", () => {
    const pushed = row({ generation: 2, deploymentId: 7, posted: "1:success" });
    expect(nextDeploymentCall(pushed, WANTED)).toEqual({ kind: "create", generation: 2 });
  });

  it("marks the deployment inactive when the preview is no longer wanted", () => {
    const closed = row({ deploymentId: 7, posted: "1:success" });
    expect(nextDeploymentCall(closed, null)).toEqual({
      kind: "status",
      deploymentId: 7,
      generation: 1,
      state: "inactive",
      description: "Preview removed",
    });
  });

  it("marks inactive the generation that was posted, even if a newer one came since", () => {
    const pushedThenClosed = row({ generation: 3, deploymentId: 7, posted: "2:in_progress" });
    expect(nextDeploymentCall(pushedThenClosed, null)).toMatchObject({
      generation: 2,
      state: "inactive",
    });
  });

  it("posts inactive once only", () => {
    expect(nextDeploymentCall(row({ deploymentId: 7, posted: "1:inactive" }), null)).toBeNull();
  });

  it("does nothing for a preview never deployed and not wanted (queued, closed early)", () => {
    expect(nextDeploymentCall(row(), null)).toBeNull();
  });

  it("creates a new deployment when a preview is wanted again after being inactive", () => {
    const back = row({ deploymentId: 7, posted: "1:inactive" });
    expect(nextDeploymentCall(back, WANTED)).toEqual({ kind: "create", generation: 1 });
  });
});

describe("postedAfter", () => {
  it("records a created deployment as pending for its generation", () => {
    expect(postedAfter({ kind: "create", generation: 3 })).toBe("3:pending");
  });

  it("records a status as its generation and state", () => {
    const call = nextDeploymentCall(row({ deploymentId: 7, posted: "1:success" }), null)!;
    expect(postedAfter(call)).toBe("1:inactive");
  });
});
