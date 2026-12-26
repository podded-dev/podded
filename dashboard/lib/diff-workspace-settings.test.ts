import { describe, expect, it } from "vitest";

import type { ApplicationSecret, Role, WorkspaceSettings } from "@/lib/contracts";

import { diffWorkspaceSettings } from "./diff-workspace-settings";

const backend: Role = {
  alias: "backend",
  repos: [{ url: "https://github.com/acme/api.git", access: "read" }],
  tools: ["claude-code", "python"],
  egressHosts: ["api.anthropic.com", "pypi.org"],
  mounts: [{ path: "/data/fixtures", access: "read-only" }],
};

const KEY = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl";

const settings = (roles: Role[], pods: WorkspaceSettings["pods"] = []): WorkspaceSettings => ({
  roles,
  pods,
});

describe("diffWorkspaceSettings", () => {
  it("says what a role's spend limit changed from and to", () => {
    const limited: Role = { ...backend, budget: { usd: 25, period: "week" } };
    expect(diffWorkspaceSettings(settings([backend]), settings([limited])).changes).toEqual([
      'Role "backend" changed: spend limit no limit → $25 per pod per week',
    ]);
    expect(diffWorkspaceSettings(settings([limited]), settings([backend])).changes).toEqual([
      'Role "backend" changed: spend limit $25 per pod per week → no limit',
    ]);
  });

  it("says which MCP servers a role gained or lost (#347)", () => {
    const withLinear: Role = { ...backend, mcpServers: ["linear"] };
    expect(diffWorkspaceSettings(settings([backend]), settings([withLinear])).changes).toEqual([
      'Role "backend" changed: MCP servers added linear',
    ]);
    expect(
      diffWorkspaceSettings(settings([withLinear]), settings([{ ...backend, mcpServers: [] }]))
        .changes,
    ).toEqual(['Role "backend" changed: MCP servers removed linear']);
    // No list and an empty one are the same: no MCP server.
    expect(
      diffWorkspaceSettings(settings([backend]), settings([{ ...backend, mcpServers: [] }]))
        .changes,
    ).toEqual([]);
  });

  it("says what a role's rule for an MCP server's tools changed from and to (#348)", () => {
    const withLinear: Role = { ...backend, mcpServers: ["linear"] };
    const blocking: Role = {
      ...withLinear,
      mcpTools: { linear: { default: "allow", except: ["delete_issue"] } },
    };
    const allowing: Role = {
      ...withLinear,
      mcpTools: { linear: { default: "block", except: ["list_issues", "get_issue"] } },
    };
    expect(diffWorkspaceSettings(settings([withLinear]), settings([blocking])).changes).toEqual([
      'Role "backend" changed: MCP tools of linear: every tool allowed → blocked: delete_issue; every other tool allowed',
    ]);
    expect(diffWorkspaceSettings(settings([blocking]), settings([allowing])).changes).toEqual([
      'Role "backend" changed: MCP tools of linear: blocked: delete_issue; every other tool allowed → allowed: get_issue, list_issues; every other tool blocked',
    ]);
    // A server added with its rule says both; the order of a rule's tools does not count.
    expect(diffWorkspaceSettings(settings([backend]), settings([allowing])).changes).toEqual([
      'Role "backend" changed: MCP servers added linear; MCP tools of linear: every tool allowed → allowed: get_issue, list_issues; every other tool blocked',
    ]);
    const reordered: Role = {
      ...withLinear,
      mcpTools: { linear: { default: "block", except: ["get_issue", "list_issues"] } },
    };
    expect(diffWorkspaceSettings(settings([allowing]), settings([reordered])).changes).toEqual([]);
    // A server removed takes its rule with it: the removal says it all.
    expect(diffWorkspaceSettings(settings([allowing]), settings([backend])).changes).toEqual([
      'Role "backend" changed: MCP servers removed linear',
    ]);
  });

  it("says what a role's memory limit changed from and to", () => {
    const withMemory = (memory: string): Role => ({ ...backend, resources: { memory } });
    expect(
      diffWorkspaceSettings(settings([backend]), settings([withMemory("8Gi")])).changes,
    ).toEqual(['Role "backend" changed: memory limit 4Gi (default) → 8Gi']);
    expect(
      diffWorkspaceSettings(settings([withMemory("8Gi")]), settings([withMemory("16Gi")])).changes,
    ).toEqual(['Role "backend" changed: memory limit 8Gi → 16Gi']);
    expect(
      diffWorkspaceSettings(settings([withMemory("1536Mi")]), settings([backend])).changes,
    ).toEqual(['Role "backend" changed: memory limit 1536Mi → 4Gi (default)']);
    expect(
      diffWorkspaceSettings(settings([withMemory("8192Mi")]), settings([withMemory("8Gi")]))
        .changes,
    ).toEqual([]);
  });

  it("lists every role as added for the first version", () => {
    expect(diffWorkspaceSettings(null, settings([backend])).changes).toEqual([
      'Role "backend" added',
    ]);
  });

  it("lists added and removed roles", () => {
    const frontend: Role = { ...backend, alias: "frontend" };
    expect(diffWorkspaceSettings(settings([backend]), settings([frontend])).changes).toEqual([
      'Role "backend" removed',
      'Role "frontend" added',
    ]);
  });

  it("says what changed inside a role, on one line", () => {
    const next: Role = {
      ...backend,
      repos: [
        { url: "https://github.com/acme/api.git", access: "write" },
        { url: "https://github.com/acme/web.git", access: "read" },
      ],
      tools: ["claude-code", "go"],
      egressHosts: ["api.anthropic.com", "proxy.golang.org"],
      mounts: [],
      runtime: "gvisor",
    };
    expect(diffWorkspaceSettings(settings([backend]), settings([next])).changes).toEqual([
      'Role "backend" changed: tools added go, removed python; ' +
        "repository https://github.com/acme/web.git added (read), " +
        "https://github.com/acme/api.git access read → write; " +
        "hosts added proxy.golang.org, removed pypi.org; " +
        "folder /data/fixtures removed; runtime standard → gvisor",
    ]);
  });

  it("says nothing about a role when only the order of its lists changed", () => {
    const reordered: Role = { ...backend, tools: ["python", "claude-code"] };
    expect(diffWorkspaceSettings(settings([backend]), settings([reordered])).changes).toEqual([]);
  });

  it("lists pods added, removed and moved to another role", () => {
    const pod = {
      id: "alice",
      role: "backend",
      owner: "Alice",
      developerKeys: [KEY],
      state: "running" as const,
    };
    const frontend: Role = { ...backend, alias: "frontend" };
    const before = settings([backend, frontend], [pod, { ...pod, id: "bob" }]);
    const after = settings(
      [backend, frontend],
      [
        { ...pod, role: "frontend" },
        { ...pod, id: "carol" },
      ],
    );
    expect(diffWorkspaceSettings(before, after).changes).toEqual([
      'Pod "bob" removed',
      'Pod "carol" added',
      'Pod "alice" changed: role backend → frontend',
    ]);
  });

  it("never asks for a model download", () => {
    expect(diffWorkspaceSettings(null, settings([backend])).requiresDownload).toEqual([]);
  });

  describe("the model gateway", () => {
    const gateway = {
      baseUrl: "https://api.together.xyz/v1",
      models: [{ alias: "qwen3-coder", model: "Qwen/Qwen3-Coder-480B-A35B-Instruct" }],
    };

    it("lists a gateway that is set up", () => {
      expect(
        diffWorkspaceSettings(settings([backend]), { ...settings([backend]), gateway }).changes,
      ).toEqual(["Model gateway added: https://api.together.xyz/v1, models qwen3-coder"]);
    });

    it("lists a gateway that is removed", () => {
      expect(
        diffWorkspaceSettings({ ...settings([backend]), gateway }, settings([backend])).changes,
      ).toEqual(["Model gateway removed"]);
    });

    it("says what changed in it: the provider's address, and the models offered", () => {
      const next = {
        baseUrl: "https://api.fireworks.ai/inference/v1",
        models: [
          gateway.models[0],
          { alias: "llama-70b", model: "meta-llama/Llama-3.3-70B-Instruct-Turbo" },
        ],
      };
      expect(
        diffWorkspaceSettings(
          { ...settings([backend]), gateway },
          { ...settings([backend]), gateway: next },
        ).changes,
      ).toEqual([
        "Model gateway changed: provider https://api.together.xyz/v1 → https://api.fireworks.ai/inference/v1; models added llama-70b",
      ]);
    });

    it("notices a model that is now served by another provider model", () => {
      const next = { ...gateway, models: [{ alias: "qwen3-coder", model: "Qwen/Qwen3-8B" }] };
      expect(
        diffWorkspaceSettings(
          { ...settings([backend]), gateway },
          { ...settings([backend]), gateway: next },
        ).changes,
      ).toEqual(['Model gateway changed: model "qwen3-coder" now uses Qwen/Qwen3-8B']);
    });

    it("says nothing about a gateway that did not change", () => {
      expect(
        diffWorkspaceSettings(
          { ...settings([backend]), gateway },
          { ...settings([backend]), gateway },
        ).changes,
      ).toEqual([]);
    });
  });

  describe("previews", () => {
    const API = "https://github.com/acme/api.git";
    const WEB = "https://github.com/acme/web.git";
    const previews = {
      domain: "acme-previews.com",
      maxRunning: 3,
      ttlDays: 7,
      repos: [{ url: API, role: "backend" }],
    };
    const withPreviews = (value?: WorkspaceSettings["previews"]) => ({
      ...settings([backend]),
      ...(value ? { previews: value } : {}),
    });

    it("lists previews that are turned on", () => {
      expect(diffWorkspaceSettings(withPreviews(), withPreviews(previews)).changes).toEqual([
        `Previews added: acme-previews.com, at most 3 running, 7 days, repositories ${API} (backend)`,
      ]);
    });

    it("lists previews that are turned off", () => {
      expect(diffWorkspaceSettings(withPreviews(previews), withPreviews()).changes).toEqual([
        "Previews removed",
      ]);
    });

    it("says what changed in previews", () => {
      const next = {
        domain: "acme-pr.dev",
        maxRunning: 5,
        ttlDays: 14,
        repos: [
          { url: API, role: "full" },
          { url: WEB, role: "backend" },
        ],
      };
      expect(diffWorkspaceSettings(withPreviews(previews), withPreviews(next)).changes).toEqual([
        "Previews changed: domain acme-previews.com → acme-pr.dev; at most 3 → 5 running; " +
          `7 → 14 days without a push; repository ${WEB} added (backend), ${API} role backend → full`,
      ]);
    });

    it("says nothing about previews that did not change", () => {
      expect(diffWorkspaceSettings(withPreviews(previews), withPreviews(previews)).changes).toEqual(
        [],
      );
    });
  });

  describe("application secrets", () => {
    const P1 = "podded_placeholder_k3q7wz2n5x4m6pa2hb7ve5ty4rc3dj6s";
    const P2 = "podded_placeholder_a2b3c4d5e6f7g2h3i4j5k6l7m2n3o4p5";
    const stripe: ApplicationSecret = {
      name: "STRIPE_KEY",
      placeholder: P1,
      boundHosts: ["api.stripe.com"],
      roles: ["backend"],
    };
    const withSecrets = (...applicationSecrets: ApplicationSecret[]): WorkspaceSettings => ({
      ...settings([backend]),
      ...(applicationSecrets.length > 0 ? { applicationSecrets } : {}),
    });

    it("lists a secret that is added, with its bound hosts and roles, never a value", () => {
      const unused: ApplicationSecret = {
        ...stripe,
        name: "SENTRY_TOKEN",
        placeholder: P2,
        roles: [],
      };
      expect(diffWorkspaceSettings(withSecrets(), withSecrets(stripe, unused)).changes).toEqual([
        'Application secret "STRIPE_KEY" added: bound to api.stripe.com, given to backend',
        'Application secret "SENTRY_TOKEN" added: bound to api.stripe.com, given to no role',
      ]);
    });

    it("lists a secret that is removed", () => {
      expect(diffWorkspaceSettings(withSecrets(stripe), withSecrets()).changes).toEqual([
        'Application secret "STRIPE_KEY" removed',
      ]);
    });

    it("says what changed in a secret: its bound hosts, its roles and its placeholder", () => {
      const next: ApplicationSecret = {
        name: "STRIPE_KEY",
        placeholder: P2,
        boundHosts: ["files.stripe.com"],
        roles: ["data"],
      };
      expect(diffWorkspaceSettings(withSecrets(stripe), withSecrets(next)).changes).toEqual([
        'Application secret "STRIPE_KEY" changed: bound hosts added files.stripe.com, removed ' +
          "api.stripe.com; roles added data, removed backend; new placeholder",
      ]);
    });

    it("says nothing about a secret that did not change, nor about the order of its lists", () => {
      const wider = {
        ...stripe,
        boundHosts: ["api.stripe.com", "files.stripe.com"],
        roles: ["backend", "data"],
      };
      const reordered = {
        ...wider,
        boundHosts: ["files.stripe.com", "api.stripe.com"],
        roles: ["data", "backend"],
      };
      expect(diffWorkspaceSettings(withSecrets(wider), withSecrets(reordered)).changes).toEqual([]);
    });
  });
});
