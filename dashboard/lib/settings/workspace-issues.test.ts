import { describe, expect, it } from "vitest";

import { type Role, workspaceSettingsSchema } from "@/lib/contracts";

import { describeWorkspaceIssues } from "./workspace-issues";

const role = (overrides: Partial<Role> = {}): Role => ({
  alias: "backend",
  repos: [],
  tools: [],
  egressHosts: [],
  mounts: [],
  ...overrides,
});

/** The readable problems with `value`, as the contract finds them. */
function problems(value: { roles: unknown[]; pods: unknown[] }) {
  const parsed = workspaceSettingsSchema.safeParse(value);
  if (parsed.success) return [];
  return describeWorkspaceIssues(value, parsed.error.issues).map((p) => p.text);
}

describe("describeWorkspaceIssues", () => {
  it("names a role's rule for an MCP server's tools (#348)", () => {
    const value = {
      roles: [
        role({
          mcpServers: ["linear"],
          mcpTools: {
            linear: { default: "allow", except: ["delete issue"] },
            github: { default: "block" },
          },
        }),
      ],
      pods: [],
    };
    expect(problems(value)).toEqual([
      'Role "backend", MCP tools: Enter a tool\'s name as the service gives it.',
      'Role "backend", MCP tools: "github" is not one of the role\'s MCP servers.',
    ]);
  });

  it("names a role's memory limit", () => {
    const value = { roles: [role({ resources: { memory: "128Gi" } })], pods: [] };
    expect(problems(value)).toEqual([
      'Role "backend", memory limit: Enter a whole number of Mi or Gi, from 1Gi to 64Gi (for example 8Gi).',
    ]);
  });

  it("names the role and the line of a list, with the contract's own message", () => {
    const value = {
      roles: [
        role({
          repos: [
            { url: "https://github.com/acme/api.git", access: "read" },
            { url: "git@github.com:acme/web.git", access: "read" },
          ],
          egressHosts: ["api.anthropic.com", "*.npmjs.org"],
          mounts: [{ path: "/etc", access: "read-only" }],
        }),
      ],
      pods: [],
    };
    expect(problems(value)).toEqual([
      'Role "backend", repository 2: Enter the repository\'s https:// address (for example https://github.com/acme/api.git), without a password or token.',
      'Role "backend", allowed host 2: Enter a hostname such as registry.npmjs.org: lowercase, no *, no port, no https://.',
      'Role "backend", folder 1: Enter a folder under /data/ (for example /data/fixtures) using letters, digits and . _ - only.',
    ]);
  });

  it("names a role by its position when its name is not valid", () => {
    expect(problems({ roles: [role({ alias: "Back End" })], pods: [] })).toEqual([
      "Role 1, name: Use 1 to 40 lowercase letters, digits, dots and dashes, starting with a letter or digit.",
    ]);
  });

  it("reports duplicates on the list and on the role", () => {
    const value = {
      roles: [role({ egressHosts: ["github.com", "github.com"] }), role()],
      pods: [],
    };
    expect(problems(value)).toEqual([
      'Role "backend", allowed hosts: A hostname is listed twice.',
      'Role "backend", name: The role alias "backend" is used more than once.',
    ]);
  });

  it("keeps a message about the settings as a whole as it is", () => {
    expect(problems({ roles: [], pods: [] })).toEqual(["Add at least one role."]);
  });

  it("names a pod by its id", () => {
    const pod = {
      id: "alice",
      role: "frontend",
      owner: "Alice",
      developerKeys: [
        "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl",
      ],
      state: "running",
    };
    expect(problems({ roles: [role()], pods: [pod] })).toEqual([
      'Pod "alice", role: The role "frontend" does not exist.',
    ]);
  });

  it("keeps the path of each problem, so a form can pick those of one role", () => {
    const value = { roles: [role(), role({ alias: "web", tools: ["Bad"] })], pods: [] };
    const parsed = workspaceSettingsSchema.safeParse(value);
    expect(parsed.success).toBe(false);
    if (parsed.success) return;
    expect(describeWorkspaceIssues(value, parsed.error.issues)).toEqual([
      {
        path: ["roles", 1, "tools", 0],
        text: 'Role "web", tool 1: Use 1 to 40 lowercase letters, digits, dots and dashes, starting with a letter or digit.',
      },
    ]);
  });

  it("names only the field for the problems of the pod a form shows", () => {
    const value = {
      roles: [role()],
      pods: [{ id: "alice", role: "backend", owner: "Alice", developerKeys: [], state: "running" }],
    };
    const parsed = workspaceSettingsSchema.safeParse(value);
    if (parsed.success) throw new Error("expected problems");
    expect(
      describeWorkspaceIssues(value, parsed.error.issues, undefined, 0).map((p) => p.text),
    ).toEqual(["Developer keys: Add the developer's public key."]);
  });

  it("names only the field for the problems of the role a form shows", () => {
    const value = {
      roles: [
        role({ egressHosts: ["github.com", "github.com"] }),
        role({ alias: "x", tools: ["Bad"] }),
      ],
      pods: [],
    };
    const parsed = workspaceSettingsSchema.safeParse(value);
    if (parsed.success) throw new Error("expected problems");
    expect(describeWorkspaceIssues(value, parsed.error.issues, 0).map((p) => p.text)).toEqual([
      "Allowed hosts: A hostname is listed twice.",
      'Role "x", tool 1: Use 1 to 40 lowercase letters, digits, dots and dashes, starting with a letter or digit.',
    ]);
  });
});
