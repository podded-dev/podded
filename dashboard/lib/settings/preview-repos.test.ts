import { describe, expect, it } from "vitest";

import type { Role } from "@/lib/contracts";

import { previewRepoChoices } from "./preview-repos";

function role(alias: string, urls: string[]): Role {
  return {
    alias,
    tools: [],
    repos: urls.map((url) => ({ url, access: "read" })),
    egressHosts: [],
    mounts: [],
  };
}

const API = "https://github.com/acme/api.git";
const WEB = "https://github.com/acme/web.git";

describe("previewRepoChoices", () => {
  it("offers a repository the App sees, in a role, whose access is ok, with its roles", () => {
    expect(
      previewRepoChoices([role("backend", [API]), role("full", [API, WEB])], { [API]: "ok" }, [
        API,
      ]).find((choice) => choice.url === API),
    ).toEqual({ url: API, roles: ["backend", "full"], blocked: null });
  });

  it("refuses a repository whose deploy key access is not ok, saying what the host answered", () => {
    const [choice] = previewRepoChoices([role("backend", [API])], { [API]: "unauthorized" }, [API]);
    expect(choice.blocked).toMatch(/refused the deploy key/);
  });

  it("refuses a repository the machine has not reported yet", () => {
    const [choice] = previewRepoChoices([role("backend", [API])], {}, [API]);
    expect(choice.blocked).toMatch(/not reported/);
  });

  it("refuses a repository the GitHub App does not see, whatever its access", () => {
    const [choice] = previewRepoChoices([role("backend", [API])], { [API]: "ok" }, []);
    expect(choice.blocked).toMatch(/GitHub App/);
  });

  it("matches the App's repositories without regard to case", () => {
    const upper = "https://github.com/Acme/API.git";
    const [choice] = previewRepoChoices([role("backend", [upper])], { [upper]: "ok" }, [API]);
    expect(choice.blocked).toBeNull();
  });

  it("lists only repositories that are in a role, each once", () => {
    const choices = previewRepoChoices(
      [role("backend", [API]), role("full", [API, WEB])],
      { [API]: "ok", [WEB]: "ok" },
      [API, WEB],
    );
    expect(choices.map((choice) => choice.url)).toEqual([API, WEB]);
  });
});
