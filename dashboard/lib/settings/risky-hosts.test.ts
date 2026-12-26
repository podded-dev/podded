import { describe, expect, it } from "vitest";

import { type Role, workspaceSettingsSchema } from "@/lib/contracts";

import { RISKY_HOSTS, describeRiskyHost, riskyHostsAdded } from "./risky-hosts";

const role = (alias: string, egressHosts: string[]): Role => ({
  alias,
  repos: [],
  tools: [],
  egressHosts,
  mounts: [],
});

describe("riskyHostsAdded", () => {
  it("names each host anyone can write to that a role gains, with the role and why", () => {
    const before = [role("backend", ["pypi.org"]), role("web", ["github.com"])];
    const after = [
      role("backend", ["pypi.org", "upload.pypi.org", "api.stripe.com"]),
      role("web", ["github.com", "api.stripe.com"]),
    ];
    const added = riskyHostsAdded(before, after);
    expect(added).toEqual([
      { role: "backend", host: "upload.pypi.org", reason: expect.stringContaining("twine upload") },
    ]);
    expect(describeRiskyHost(added[0])).toBe(
      'The role "backend" now allows upload.pypi.org: anyone can publish a package there (twine upload), so a pod could publish your code for everyone to download.',
    );
  });

  it("warns about a host a role already allowed under its old name only once", () => {
    expect(
      riskyHostsAdded([role("backend", ["github.com"])], [role("api", ["github.com"])], {
        from: "backend",
        to: "api",
      }),
    ).toEqual([]);
  });
});

describe("RISKY_HOSTS", () => {
  it("are hosts an egress allowlist can hold, each with a reason", () => {
    const hosts = [...RISKY_HOSTS.keys()];
    const parsed = workspaceSettingsSchema.safeParse({ roles: [role("all", hosts)], pods: [] });
    expect(parsed.success).toBe(true);
    for (const [host, reason] of RISKY_HOSTS) expect(reason.length, host).toBeGreaterThan(20);
  });
});
