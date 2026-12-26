import { describe, expect, it } from "vitest";

import type { Role } from "@/lib/contracts";

import { deployKeyLink, repoKeyRows, storedRepos } from "./repo-keys";

describe("deployKeyLink", () => {
  it.each([
    ["https://github.com/acme/api.git", "https://github.com/acme/api/settings/keys/new"],
    ["https://github.com/acme/api", "https://github.com/acme/api/settings/keys/new"],
    ["https://github.com/acme/api/", "https://github.com/acme/api/settings/keys/new"],
    [
      "https://github.com/Acme-Co/my.site.git",
      "https://github.com/Acme-Co/my.site/settings/keys/new",
    ],
  ])("links %s to GitHub's new deploy key page", (url, href) => {
    expect(deployKeyLink(url)).toEqual({ host: "github", href });
  });

  it.each([
    [
      "https://gitlab.com/acme/api.git",
      "https://gitlab.com/acme/api/-/settings/repository#js-deploy-keys-settings",
    ],
    [
      "https://gitlab.com/acme/api",
      "https://gitlab.com/acme/api/-/settings/repository#js-deploy-keys-settings",
    ],
  ])("links %s to the GitLab project's deploy keys settings", (url, href) => {
    expect(deployKeyLink(url)).toEqual({ host: "gitlab", href });
  });

  it.each([
    ["another host", "https://git.example.com/acme/api.git"],
    ["a path that is not owner and name", "https://github.com/acme/api/tree/main"],
    ["an owner alone", "https://github.com/acme"],
    ["a subgroup", "https://gitlab.com/acme/team/api.git"],
    ["a port", "https://github.com:8443/acme/api.git"],
    ["a name that is only .git", "https://github.com/acme/.git"],
    ["not a URL", "github.com/acme/api"],
  ])("builds no link for %s", (_case, url) => {
    expect(deployKeyLink(url)).toBeNull();
  });
});

const KEY =
  "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl podded";
const API = "https://github.com/acme/api.git";
const WEB = "https://gitlab.com/acme/web.git";
const DOCS = "https://git.example.com/acme/docs.git";

function role(alias: string, repos: Role["repos"]): Role {
  return { alias, repos, tools: [], egressHosts: [], mounts: [] };
}

describe("storedRepos", () => {
  it("reads the repositories as the machine reported them", () => {
    const repos = [{ url: API, key_present: true, public_key: KEY, access: "ok" }];
    expect(storedRepos(repos)).toEqual(repos);
  });

  it.each([
    ["nothing reported", null],
    ["not a list", { url: API }],
    ["a field the contract does not have", [{ url: API, key_present: true, private_key: "x" }]],
    ["an access the contract does not know", [{ url: API, key_present: true, access: "maybe" }]],
  ])("is null for %s: not reported yet, never an error", (_case, value) => {
    expect(storedRepos(value)).toBeNull();
  });
});

describe("repoKeyRows", () => {
  it("lists each repository of the roles once, with the roles that use it and the strongest access", () => {
    const rows = repoKeyRows(
      [
        role("backend", [
          { url: API, access: "read" },
          { url: WEB, access: "read" },
        ]),
        role("release", [{ url: API, access: "write" }]),
        role("docs", [{ url: DOCS, access: "read" }]),
      ],
      [],
    );
    expect(rows.map(({ url, roles, access }) => ({ url, roles, access }))).toEqual([
      { url: API, roles: ["backend", "release"], access: "write" },
      { url: WEB, roles: ["backend"], access: "read" },
      { url: DOCS, roles: ["docs"], access: "read" },
    ]);
  });

  it.each([
    ["ok", { key_present: true, public_key: KEY, access: "ok" }, "ok"],
    [
      "unauthorized",
      { key_present: true, public_key: KEY, access: "unauthorized" },
      "unauthorized",
    ],
    ["unreachable", { key_present: true, public_key: KEY, access: "unreachable" }, "unreachable"],
    ["none", { key_present: false, access: "none" }, "none"],
    ["an older agent's key on the machine", { key_present: true }, "older-agent-key"],
    ["an older agent's missing key", { key_present: false }, "older-agent-no-key"],
  ] as const)("gives the status of %s", (_case, report, status) => {
    const [row] = repoKeyRows(
      [role("backend", [{ url: API, access: "read" }])],
      [{ url: API, ...report }],
    );
    expect(row.status).toBe(status);
  });

  it("is waiting for the machine for a repository it has not reported, or when nothing is reported", () => {
    const roles = [role("backend", [{ url: API, access: "read" }])];
    expect(repoKeyRows(roles, [{ url: WEB, key_present: true, access: "ok" }])[0].status).toBe(
      "waiting",
    );
    expect(repoKeyRows(roles, null)[0].status).toBe("waiting");
  });

  it("carries the public key, or none for a key brought with git-key add", () => {
    const roles = [
      role("backend", [
        { url: API, access: "read" },
        { url: WEB, access: "read" },
      ]),
    ];
    const rows = repoKeyRows(roles, [
      { url: API, key_present: true, public_key: KEY, access: "unauthorized" },
      { url: WEB, key_present: true, access: "unauthorized" },
    ]);
    expect(rows.map((row) => row.publicKey)).toEqual([KEY, null]);
  });

  it("leaves out a reported repository no role uses any more", () => {
    const rows = repoKeyRows(
      [role("backend", [{ url: API, access: "read" }])],
      [{ url: DOCS, key_present: true, access: "ok" }],
    );
    expect(rows.map((row) => row.url)).toEqual([API]);
  });
});
