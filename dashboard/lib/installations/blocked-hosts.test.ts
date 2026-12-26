import { describe, expect, it } from "vitest";

import type { BlockedHost, WorkspaceSettings } from "@/lib/contracts";

import { blockedHostsByRole, storedBlockedHosts, storedDismissals } from "./blocked-hosts";

const role = (alias: string, egressHosts: string[]) => ({
  alias,
  repos: [],
  tools: [],
  egressHosts,
  mounts: [],
});
const pod = (id: string, roleAlias: string) => ({
  id,
  role: roleAlias,
  owner: id,
  developerKeys: [],
  state: "running" as const,
});

const settings: WorkspaceSettings = {
  roles: [role("backend", ["api.anthropic.com", "github.com"]), role("data", ["pypi.org"])],
  pods: [pod("alice-backend", "backend"), pod("carol-backend", "backend"), pod("bob-data", "data")],
};

const blocked = (pod: string, host: string, count: number, last: string): BlockedHost => ({
  pod,
  host,
  count,
  first: "2026-12-19T08:00:00Z",
  last,
});

describe("blockedHostsByRole", () => {
  it("groups each role's pods' refusals by host: which pods, how often, and when last", () => {
    const byRole = blockedHostsByRole(
      settings,
      [
        blocked("alice-backend", "crates.io", 3, "2026-12-20T09:30:00Z"),
        blocked("carol-backend", "crates.io", 2, "2026-12-20T10:00:00Z"),
        blocked("alice-backend", "pastebin.com", 1, "2026-12-20T09:12:41Z"),
        blocked("bob-data", "conda.anaconda.org", 7, "2026-12-20T08:45:00Z"),
      ],
      [],
      settings,
    );
    expect(byRole).toEqual({
      backend: [
        {
          host: "crates.io",
          pods: ["alice-backend", "carol-backend"],
          count: 5,
          last: "2026-12-20T10:00:00Z",
        },
        { host: "pastebin.com", pods: ["alice-backend"], count: 1, last: "2026-12-20T09:12:41Z" },
      ],
      data: [
        { host: "conda.anaconda.org", pods: ["bob-data"], count: 7, last: "2026-12-20T08:45:00Z" },
      ],
    });
  });

  it("leaves out a host the role allows now, and a pod the settings no longer have", () => {
    const byRole = blockedHostsByRole(
      settings,
      [
        blocked("alice-backend", "github.com", 4, "2026-12-20T09:00:00Z"),
        blocked("gone-pod", "crates.io", 2, "2026-12-20T09:00:00Z"),
      ],
      [],
      settings,
    );
    expect(byRole).toEqual({});
  });

  it("keeps a host allowed in a version the machine has not applied yet, marked so", () => {
    const allowed: WorkspaceSettings = {
      ...settings,
      roles: [role("backend", ["api.anthropic.com", "github.com", "crates.io"]), settings.roles[1]],
    };
    const reported = [blocked("alice-backend", "crates.io", 3, "2026-12-20T09:30:00Z")];
    const pending = {
      backend: [
        {
          host: "crates.io",
          pods: ["alice-backend"],
          count: 3,
          last: "2026-12-20T09:30:00Z",
          allowedNotApplied: true,
        },
      ],
    };
    expect(blockedHostsByRole(allowed, reported, [], settings)).toEqual(pending);
    // No version applied yet: nothing is allowed on the machine.
    expect(blockedHostsByRole(allowed, reported, [], null)).toEqual(pending);
    // Applied: the pod reaches it, nothing left to ask.
    expect(blockedHostsByRole(allowed, reported, [], allowed)).toEqual({});
  });

  it("hides a dismissed host for its role until it is blocked again after that", () => {
    const reported = [
      blocked("alice-backend", "crates.io", 3, "2026-12-20T09:30:00Z"),
      blocked("bob-data", "crates.io", 1, "2026-12-20T09:30:00Z"),
    ];
    const dismissed = [
      { role: "backend", host: "crates.io", through: "2026-12-20T09:30:00+00:00" },
    ];
    // Dismissed for backend only: data still asks.
    expect(blockedHostsByRole(settings, reported, dismissed, settings)).toEqual({
      data: [{ host: "crates.io", pods: ["bob-data"], count: 1, last: "2026-12-20T09:30:00Z" }],
    });
    const again = [blocked("alice-backend", "crates.io", 4, "2026-12-20T09:30:01Z")];
    expect(blockedHostsByRole(settings, again, dismissed, settings).backend).toHaveLength(1);
  });
});

describe("stored rows", () => {
  it("keeps the blocked hosts that read as the contract says, and none from anything else", () => {
    const good = blocked("alice-backend", "crates.io", 3, "2026-12-20T09:30:00Z");
    expect(storedBlockedHosts([good, { ...good, host: "Not A Host" }])).toEqual([good]);
    expect(storedBlockedHosts(null)).toEqual([]);
  });

  it("reads the dismissals as role, host and the time they were dismissed through", () => {
    expect(
      storedDismissals([
        { role: "backend", host: "crates.io", dismissed_through: "2026-12-20T09:30:00+00:00" },
        { role: "backend" },
      ]),
    ).toEqual([{ role: "backend", host: "crates.io", through: "2026-12-20T09:30:00+00:00" }]);
  });
});
