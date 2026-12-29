import { describe, expect, it } from "vitest";

import { describeAudit, systemActor } from "./describe-audit";

describe("describeAudit", () => {
  it("names the installation that was added or revoked", () => {
    expect(describeAudit("installation.created", { installation_id: "x", name: "Server 1" })).toBe(
      'added the installation "Server 1"',
    );
    expect(describeAudit("installation.revoked", { installation_id: "x", name: "Server 1" })).toBe(
      'revoked the installation "Server 1"',
    );
    expect(describeAudit("installation.archived", { installation_id: "x", name: "Server 1" })).toBe(
      'archived the installation "Server 1"',
    );
    expect(describeAudit("installation.restored", { installation_id: "x", name: "Server 1" })).toBe(
      'restored the installation "Server 1" to the list',
    );
  });

  it("says which version was saved", () => {
    expect(describeAudit("settings.saved", { name: "Server 1", version: 4, changes: ["x"] })).toBe(
      'saved version 4 of the settings of "Server 1"',
    );
  });

  it("says which version was restored and what it became", () => {
    expect(
      describeAudit("settings.restored", { name: "Server 1", restored_version: 2, version: 5 }),
    ).toBe('restored version 2 of the settings of "Server 1" as version 5');
  });

  it("describes member changes without naming anyone", () => {
    expect(describeAudit("member.invited", { email: "ana@example.com" })).toBe("invited a member");
    expect(describeAudit("member.removed", {})).toBe("removed a member");
  });

  it("names the GitHub account that was connected", () => {
    expect(describeAudit("github.connected", { account_login: "acme" })).toBe(
      'connected the GitHub account "acme"',
    );
    expect(describeAudit("github.connected", {})).toBe("connected a GitHub account");
  });

  it("names the pull request whose preview was rebuilt or stopped", () => {
    const details = {
      name: "Server 1",
      repo_url: "https://github.com/acme/api.git",
      pr_number: 42,
    };
    expect(describeAudit("preview.rebuilt", details)).toBe(
      'rebuilt the preview of acme/api #42 on "Server 1"',
    );
    expect(describeAudit("preview.stopped", details)).toBe(
      'stopped the preview of acme/api #42 on "Server 1"',
    );
    expect(describeAudit("preview.stopped", {})).toBe("stopped a preview");
  });

  describe("machine keys", () => {
    const details = {
      installation_id: "x",
      name: "Server 1",
      fingerprint: "1621 f426 e5da ea78 8939 9243 1d76 9033",
    };

    it("names the installation and the key's fingerprint", () => {
      expect(describeAudit("machine_key.reported", details)).toBe(
        'reported a new machine key for "Server 1" (1621 f426 e5da ea78 8939 9243 1d76 9033)',
      );
      expect(describeAudit("machine_key.confirmed", details)).toBe(
        'confirmed the machine key of "Server 1" (1621 f426 e5da ea78 8939 9243 1d76 9033)',
      );
      expect(describeAudit("machine_key.dismissed", details)).toBe(
        'dismissed a machine key of "Server 1" (1621 f426 e5da ea78 8939 9243 1d76 9033)',
      );
    });

    it("leaves out a fingerprint that is not one, and falls back without a name", () => {
      expect(describeAudit("machine_key.confirmed", { ...details, fingerprint: "<b>x</b>" })).toBe(
        'confirmed the machine key of "Server 1"',
      );
      expect(describeAudit("machine_key.reported", {})).toBe("reported a new machine key");
      expect(describeAudit("machine_key.confirmed", {})).toBe("confirmed a machine key");
      expect(describeAudit("machine_key.dismissed", {})).toBe("dismissed a machine key");
    });
  });

  it("says which version of the provider key was saved, and the machine key it was sealed to", () => {
    expect(
      describeAudit("gateway.key_saved", {
        installation_id: "x",
        name: "Server 1",
        version: 3,
        fingerprint: "1621 f426 e5da ea78 8939 9243 1d76 9033",
      }),
    ).toBe(
      'saved version 3 of the model gateway\'s provider key of "Server 1", sealed to the machine key 1621 f426 e5da ea78 8939 9243 1d76 9033',
    );
    // An entry from before keys were sealed.
    expect(describeAudit("gateway.key_saved", { installation_id: "x", name: "Server 1" })).toBe(
      'saved the model gateway\'s provider key of "Server 1"',
    );
  });

  it("names an application secret by its variable, never anything of its value (#301)", () => {
    expect(
      describeAudit("application_secret.saved", {
        installation_id: "x",
        name: "Server 1",
        secret: "STRIPE_KEY",
        version: 2,
        fingerprint: "1621 f426 e5da ea78 8939 9243 1d76 9033",
        bound_hosts: ["api.stripe.com"],
      }),
    ).toBe(
      'saved version 2 of the application secret STRIPE_KEY of "Server 1", sealed to the machine key 1621 f426 e5da ea78 8939 9243 1d76 9033',
    );
    // From #302 on, whether the secret was added or its value replaced.
    const sealed = {
      installation_id: "x",
      name: "Server 1",
      secret: "STRIPE_KEY",
      version: 1,
      fingerprint: "1621 f426 e5da ea78 8939 9243 1d76 9033",
      bound_hosts: ["api.stripe.com"],
    };
    expect(describeAudit("application_secret.saved", { ...sealed, added: true })).toBe(
      'added the application secret STRIPE_KEY to "Server 1", version 1 sealed to the machine key 1621 f426 e5da ea78 8939 9243 1d76 9033',
    );
    expect(describeAudit("application_secret.saved", { ...sealed, version: 3, added: false })).toBe(
      'replaced the value of the application secret STRIPE_KEY of "Server 1" with version 3, sealed to the machine key 1621 f426 e5da ea78 8939 9243 1d76 9033',
    );
    expect(describeAudit("application_secret.saved", { ...sealed, added: "yes" })).toBe(
      'saved version 1 of the application secret STRIPE_KEY of "Server 1", sealed to the machine key 1621 f426 e5da ea78 8939 9243 1d76 9033',
    );
    expect(
      describeAudit("application_secret.removed", {
        installation_id: "x",
        name: "Server 1",
        secret: "STRIPE_KEY",
      }),
    ).toBe('removed the application secret STRIPE_KEY of "Server 1"');
    expect(describeAudit("application_secret.saved", { name: "Server 1", secret: "a b" })).toBe(
      "saved an application secret",
    );
    expect(describeAudit("application_secret.removed", {})).toBe("removed an application secret");
  });

  it("says which host was dismissed for which role (#315)", () => {
    const details = { installation_id: "x", name: "Server 1", role: "backend", host: "crates.io" };
    expect(describeAudit("blocked_host.dismissed", details)).toBe(
      'dismissed the blocked host crates.io for the role backend of "Server 1"',
    );
    expect(describeAudit("blocked_host.dismissed", { ...details, host: "<b>x</b>" })).toBe(
      "dismissed a blocked host",
    );
  });

  it("falls back to generic words when the details are missing or of an unexpected shape", () => {
    expect(describeAudit("installation.created", null)).toBe("added an installation");
    expect(describeAudit("installation.revoked", { name: 42 })).toBe("revoked an installation");
    expect(describeAudit("settings.saved", "oops")).toBe("saved settings");
    expect(describeAudit("settings.restored", { name: "S", restored_version: "2" })).toBe(
      'restored settings of "S"',
    );
  });

  it("does not echo an action it does not know", () => {
    expect(describeAudit("something.else", { name: "Server 1" })).toBe(
      "did something unrecognised",
    );
  });
});

describe("MCP connections (#347)", () => {
  const details = { installation_id: "x", name: "Server 1", pod_id: "alice-backend" };

  it("says for which pod a connect link was made, never the link", () => {
    expect(describeAudit("mcp_link.created", details)).toBe(
      'made a connect link for the pod alice-backend of "Server 1"',
    );
    expect(describeAudit("mcp_link.created", { ...details, pod_id: "Not A Pod" })).toBe(
      "made a connect link for a pod",
    );
  });

  it("says which services a pod's developer connected", () => {
    expect(
      describeAudit("mcp_token.connected", { ...details, servers: ["linear", "sentry"] }),
    ).toBe('connected linear and sentry for the pod alice-backend of "Server 1"');
    expect(describeAudit("mcp_token.connected", { ...details, servers: ["linear"] })).toBe(
      'connected linear for the pod alice-backend of "Server 1"',
    );
    expect(describeAudit("mcp_token.connected", { ...details, servers: ["a b"] })).toBe(
      "connected an MCP server for a pod",
    );
    expect(describeAudit("mcp_token.connected", {})).toBe("connected an MCP server for a pod");
  });

  it("says whose token for which service was removed", () => {
    expect(describeAudit("mcp_token.removed", { ...details, server: "linear" })).toBe(
      'removed the linear token of the pod alice-backend of "Server 1"',
    );
    expect(describeAudit("mcp_token.removed", details)).toBe("removed a pod's MCP token");
  });
});

describe("systemActor", () => {
  it("names the machine as the one who reported a new key, since no person did", () => {
    expect(systemActor("machine_key.reported")).toBe("The machine");
  });

  it("names the pod's developer as the one who connected a service through a link (#347)", () => {
    expect(systemActor("mcp_token.connected")).toBe("The pod's developer");
  });

  it("knows no one else: a person's action without a person is someone unknown", () => {
    expect(systemActor("settings.saved")).toBeNull();
    expect(systemActor("machine_key.confirmed")).toBeNull();
  });
});
