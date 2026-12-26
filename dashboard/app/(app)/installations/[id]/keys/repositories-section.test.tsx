// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import type { RepoKeyRow } from "@/lib/installations/repo-keys";

import { RepositoriesSection } from "./repositories-section";

afterEach(cleanup);

const KEY =
  "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl podded";
const API = "https://github.com/acme/api.git";
const WEB = "https://gitlab.com/acme/web";
const DOCS = "https://git.example.com/acme/docs.git";
const NOW = new Date("2026-12-17T10:00:00.000Z");
const JUST_NOW = "2026-12-17T09:59:30.000Z";

function row(overrides: Partial<RepoKeyRow> = {}): RepoKeyRow {
  return {
    url: API,
    roles: ["backend"],
    access: "read",
    status: "unauthorized",
    publicKey: KEY,
    ...overrides,
  };
}

function show(rows: RepoKeyRow[], lastSeenAt: string | null = JUST_NOW) {
  render(<RepositoriesSection rows={rows} lastSeenAt={lastSeenAt} now={NOW} />);
}

const item = (url: string) => screen.getByRole("listitem", { name: url });

describe("RepositoriesSection", () => {
  it.each([
    ["ok", "Working"],
    ["unauthorized", "Refused by the host"],
    ["unreachable", "Host unreachable"],
    ["none", "No key yet"],
    ["older-agent-key", "Key on the machine, status unknown"],
    ["older-agent-no-key", "No key yet"],
    ["waiting", "Waiting for the machine"],
  ] as const)("shows the status %s as %s", (status, label) => {
    show([row({ status })]);
    expect(within(item(API)).getByText(label)).toBeTruthy();
  });

  it("names the roles that use the repository and the access they ask for", () => {
    show([row({ roles: ["backend", "release"], access: "write" })]);
    expect(item(API).textContent).toMatch(/backend, release/);
    expect(item(API).textContent).toMatch(/write/);
  });

  it("shows the public key in full with a button to copy it, when the host refused it", () => {
    show([row()]);
    expect(within(item(API)).getByText(KEY).tagName).toBe("CODE");
    expect(
      within(item(API)).getByRole("button", { name: `Copy the public key of ${API}` }),
    ).toBeTruthy();
    expect(item(API).textContent).toMatch(/The status updates after the machine's next check\./);
  });

  it("shows no steps for a working repository", () => {
    show([row({ status: "ok" })]);
    expect(within(item(API)).queryByRole("button")).toBeNull();
    expect(within(item(API)).queryByText(KEY)).toBeNull();
  });

  it("links a GitHub repository to its new deploy key page", () => {
    show([row()]);
    expect(within(item(API)).getByRole("link").getAttribute("href")).toBe(
      "https://github.com/acme/api/settings/keys/new",
    );
  });

  it("links a GitLab project to its deploy keys settings", () => {
    show([row({ url: WEB })]);
    expect(within(item(WEB)).getByRole("link").getAttribute("href")).toBe(
      "https://gitlab.com/acme/web/-/settings/repository#js-deploy-keys-settings",
    );
  });

  it("says where to add the key on another host, without a link", () => {
    show([row({ url: DOCS })]);
    expect(within(item(DOCS)).queryByRole("link")).toBeNull();
    expect(item(DOCS).textContent).toMatch(/git\.example\.com/);
  });

  it("says where to add the key, without a link, for a URL that is not owner and name", () => {
    const url = "https://gitlab.com/acme/team/api.git";
    show([row({ url })]);
    expect(within(item(url)).queryByRole("link")).toBeNull();
    expect(item(url).textContent).toMatch(/On gitlab\.com, add it as a deploy key/);
  });

  it("says the machine makes a missing key, or how to make one when its agent is older", () => {
    show([
      row({ status: "none", publicKey: null }),
      row({ url: WEB, status: "older-agent-no-key", publicKey: null }),
    ]);
    expect(item(API).textContent).toMatch(/The machine makes the key on its next check/);
    expect(item(WEB).textContent).not.toMatch(/The machine makes the key/);
    expect(item(WEB).textContent).toMatch(/update the machine/);
  });

  it("reminds to allow write access only when a role writes", () => {
    show([row({ access: "write" }), row({ url: WEB, access: "write" }), row({ url: DOCS })]);
    expect(item(API).textContent).toMatch(/Allow write access/);
    expect(item(WEB).textContent).toMatch(/Grant write permissions to this key/);
    expect(item(DOCS).textContent).not.toMatch(/write access|write permissions/i);
  });

  it("says a key brought with git-key add was provided on the machine, instead of steps", () => {
    show([row({ publicKey: null })]);
    expect(item(API).textContent).toMatch(/Key provided on the machine/);
    expect(within(item(API)).queryByRole("button")).toBeNull();
    expect(within(item(API)).queryByRole("link")).toBeNull();
  });

  it("says a working key brought with git-key add was provided on the machine", () => {
    show([row({ status: "ok", publicKey: null })]);
    expect(item(API).textContent).toMatch(/Key provided on the machine/);
  });

  it("shows nothing more for an older agent that only says a key is on the machine", () => {
    show([row({ status: "older-agent-key", publicKey: null })]);
    expect(item(API).textContent).not.toMatch(/Key provided on the machine/);
    expect(within(item(API)).queryByRole("button")).toBeNull();
  });

  it("says when the machine last reported once it has been silent a while", () => {
    show([row()], "2026-12-17T08:00:00.000Z");
    expect(screen.getByText(/last reported 2 h ago/)).toBeTruthy();
  });

  it("says nothing about the last report when it is recent", () => {
    show([row()]);
    expect(screen.queryByText(/last reported/)).toBeNull();
  });

  it("says when no role uses a repository yet", () => {
    show([]);
    expect(screen.getByText(/No role uses a repository yet/)).toBeTruthy();
  });
});
