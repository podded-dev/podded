import { describe, expect, it } from "vitest";

import type { Pod, Role, WorkspaceSettings } from "@/lib/contracts";
import type { ReportedPod } from "@/lib/installations/pods";

import { podRows } from "./pod-rows";

const role = (overrides: Partial<Role> = {}): Role => ({
  alias: "backend",
  repos: [],
  tools: ["claude-code", "node"],
  egressHosts: [],
  mounts: [],
  ...overrides,
});

const pod = (overrides: Partial<Pod> = {}): Pod => ({
  id: "alice-backend",
  role: "backend",
  owner: "Alice Martin",
  developerKeys: [
    "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGq3b6Zt9g1yC0Qq4bq8cEJ0r2Tz3G7wK1Lw5n9X0aBc",
  ],
  state: "running",
  ...overrides,
});

const settings = (pods: Pod[], roles: Role[] = [role()]): WorkspaceSettings => ({ roles, pods });

const reported = (overrides: Partial<ReportedPod> = {}): ReportedPod => ({
  id: "alice-backend",
  state: "ready",
  reason: null,
  ...overrides,
});

const ssh = { host: "192.168.1.20", port: 30022, fingerprint: `SHA256:${"a".repeat(43)}` };

describe("podRows", () => {
  it("shows a pod the agent has not reported yet as creating", () => {
    const rows = podRows(settings([pod()]), null);
    expect(rows).toEqual([
      {
        id: "alice-backend",
        owner: "Alice Martin",
        role: "backend",
        tools: ["claude-code", "node"],
        desired: "running",
        display: "creating",
        reason: null,
        ssh: null,
      },
    ]);
  });

  it("shows the reported state of a pod that should run", () => {
    const rows = podRows(settings([pod()]), [reported({ state: "ready", ssh })]);
    expect(rows[0].display).toBe("ready");
    expect(rows[0].ssh).toEqual(ssh);
  });

  it("shows a failed pod with the agent's reason", () => {
    const rows = podRows(settings([pod()]), [
      reported({ state: "failed", reason: "An image could not be pulled." }),
    ]);
    expect(rows[0].display).toBe("failed");
    expect(rows[0].reason).toBe("An image could not be pulled.");
  });

  it("shows a pod that should run but is still reported stopped as starting", () => {
    const rows = podRows(settings([pod()]), [reported({ state: "stopped" })]);
    expect(rows[0].display).toBe("starting");
  });

  it("shows a pod that should stop but is still reported ready as stopping", () => {
    const rows = podRows(settings([pod({ state: "stopped" })]), [reported({ state: "ready" })]);
    expect(rows[0].display).toBe("stopping");
  });

  it("shows a stopped pod as stopped, reported or not", () => {
    expect(podRows(settings([pod({ state: "stopped" })]), null)[0].display).toBe("stopped");
    expect(
      podRows(settings([pod({ state: "stopped" })]), [reported({ state: "stopped" })])[0].display,
    ).toBe("stopped");
  });

  it("keeps a deleted pod visible as deleting until the agent stops reporting it", () => {
    const rows = podRows(settings([]), [reported({ state: "ready", ssh })]);
    expect(rows).toEqual([
      {
        id: "alice-backend",
        owner: null,
        role: null,
        tools: [],
        desired: null,
        display: "deleting",
        reason: null,
        ssh: null,
      },
    ]);
  });

  it("uses the pod's own tools over the role's when it has them", () => {
    const rows = podRows(settings([pod({ tools: ["python"] })]), null);
    expect(rows[0].tools).toEqual(["python"]);
  });

  it("lists the settings' pods in order, deleting ones last", () => {
    const rows = podRows(settings([pod(), pod({ id: "bob-backend", owner: "Bob" })]), [
      reported({ id: "gone-pod", state: "stopped" }),
      reported({ id: "bob-backend", state: "ready" }),
    ]);
    expect(rows.map((row) => [row.id, row.display])).toEqual([
      ["alice-backend", "creating"],
      ["bob-backend", "ready"],
      ["gone-pod", "deleting"],
    ]);
  });

  it("has no rows without settings and without a report", () => {
    expect(podRows(null, null)).toEqual([]);
  });
});
