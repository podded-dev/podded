import { describe, expect, it } from "vitest";

import type { SecretTest, WorkspaceSettings } from "@/lib/contracts";

import { attentionCounts, type AttentionFacts, attentionItems } from "./attention";

const ID = "0b6ac2f4-3b7e-4d7c-8d2c-5a1f0e7b9c11";
const NOW = new Date("2026-12-29T12:00:00Z");
const JUST_NOW = "2026-12-29T11:59:30Z";

/** A connected workspace installation with nothing wrong. */
const healthy: AttentionFacts = {
  id: ID,
  revoked: false,
  state: "ok",
  lastSeenAt: JUST_NOW,
  report: {
    error: null,
    selfcheck: { passed: 12, failed: 0, skipped: 0, lockdown_enabled: true, checks: [] },
  },
  release: { running: "1.4.0", offered: "1.4.0", target: null, targetAt: null },
  settings: null,
  applied: null,
  pods: [],
  repos: [],
  machineKeys: [],
  providerKey: null,
  reportedSecrets: null,
  blockedHosts: [],
  dismissals: [],
};

const role = (alias: string, egressHosts: string[] = [], repos: string[] = []) => ({
  alias,
  repos: repos.map((url) => ({ url, access: "read" as const })),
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
  roles: [role("backend"), role("data")],
  pods: [pod("alice-api", "backend"), pod("carol-api", "backend"), pod("bob-web", "data")],
};

const items = (facts: Partial<AttentionFacts> = {}) =>
  attentionItems({ ...healthy, ...facts }, NOW);

/** Each line as [what it says, where it goes], the path without the installation's own part. */
const lines = (facts: Partial<AttentionFacts> = {}) =>
  items(facts).map((item) => [item.text, item.href.replace(`/installations/${ID}`, "")]);

describe("attentionItems", () => {
  it("is empty when nothing is wrong", () => {
    expect(items()).toEqual([]);
  });

  describe("the machine", () => {
    it("says it is offline and when it last reported", () => {
      expect(lines({ lastSeenAt: "2026-12-29T10:00:00Z" })).toEqual([
        ["The machine is offline: it last reported 2 h ago.", "#timeline-heading"],
      ]);
    });

    it("says it is offline when it never reported: enrolling alone is not a report", () => {
      const enrolled = { state: "connected" as const, lastSeenAt: "2026-12-29T10:00:00Z" };
      expect(lines({ ...enrolled, report: null })).toEqual([
        ["The machine is offline: it has not reported yet.", "#timeline-heading"],
      ]);
    });

    it("says its last settings failed to apply, in the machine's words", () => {
      const report = { ...healthy.report!, error: { code: "helm_failed", message: "No space." } };
      expect(lines({ state: "error", report })).toEqual([
        [
          "The machine reported that its last settings failed to apply: No space.",
          "/history#versions",
        ],
      ]);
    });

    it("gives the error's code when the machine sent no message", () => {
      const report = { ...healthy.report!, error: { code: "helm_failed" } };
      expect(lines({ state: "error", report })).toEqual([
        [
          "The machine reported that its last settings failed to apply: helm_failed.",
          "/history#versions",
        ],
      ]);
    });

    it("says an update failed, not the settings, linking to the release", () => {
      const message = "Installing release 1.5.0 failed (install.sh status 1).";
      const report = { ...healthy.report!, error: { code: "update_install_failed", message } };
      expect(lines({ state: "error", report })).toEqual([
        [
          "The machine reported that its update failed: Installing release 1.5.0 failed (install.sh status 1).",
          "#release-heading",
        ],
      ]);
    });

    it("says only that it is offline when it also failed before: that is old news", () => {
      const report = { ...healthy.report!, error: { code: "helm_failed" } };
      expect(
        items({ state: "error", report, lastSeenAt: "2026-12-29T10:00:00Z" }).map((i) => i.kind),
      ).toEqual(["offline"]);
    });
  });

  describe("the self-check", () => {
    const report = (selfcheck: Partial<NonNullable<AttentionFacts["report"]>["selfcheck"]>) => ({
      report: { error: null, selfcheck: { ...healthy.report!.selfcheck!, ...selfcheck } },
    });

    it("says the network lockdown is off", () => {
      expect(lines(report({ lockdown_enabled: false }))).toEqual([
        ["The machine reported that its network lockdown is off.", "#selfcheck-heading"],
      ]);
    });

    it("says how many checks failed", () => {
      expect(lines(report({ failed: 1 }))).toEqual([
        ["The machine reported that 1 self-check failed.", "#selfcheck-heading"],
      ]);
      expect(lines(report({ failed: 3 }))).toEqual([
        ["The machine reported that 3 self-checks failed.", "#selfcheck-heading"],
      ]);
    });

    it("says nothing of a self-check that was not reported", () => {
      expect(items({ report: { error: null, selfcheck: null } })).toEqual([]);
    });
  });

  describe("pods", () => {
    it("says which pod failed, and why", () => {
      const pods = [
        { id: "alice-api", state: "ready" as const, reason: null },
        { id: "bob-web", state: "failed" as const, reason: "An image could not be pulled." },
      ];
      expect(lines({ pods })).toEqual([
        [
          "The machine reported that the pod bob-web failed: An image could not be pulled.",
          "/pods#pod-bob-web",
        ],
      ]);
    });

    it("says which pod reached its spend limit, linking to the role that sets it", () => {
      const pods = [
        { id: "alice-api", state: "ready" as const, reason: null, budget_reached: true },
      ];
      expect(lines({ pods, settings, applied: settings })).toEqual([
        ["The pod alice-api reached its spend limit on the model gateway.", "/roles#role-backend"],
      ]);
    });

    it("says nothing of a pod the settings no longer have: the machine is deleting it", () => {
      const pods = [
        { id: "gone", state: "failed" as const, reason: "An image could not be pulled." },
        { id: "gone-too", state: "ready" as const, reason: null, budget_reached: true },
      ];
      expect(items({ pods, settings, applied: settings })).toEqual([]);
    });
  });

  describe("keys", () => {
    const ONE = {
      recipient: "age17skzq8ksmgm688agygthln8657rsne7m3cn8dau4gmnaxy4ytuzq6mvg9a",
      fingerprint: "1621 f426 e5da ea78 8939 9243 1d76 9033",
    };
    const TWO = {
      recipient: "age1vgeer9f7gneyklx8hwhxrq3fxurcg5zhm4nzxrvt6ct54xdhy55sjjyp0x",
      fingerprint: "54fa 1757 4a45 eec0 713a ade2 33ce e992",
    };
    const key = (
      which: typeof ONE,
      state: "pending" | "confirmed" | "dismissed",
    ): AttentionFacts["machineKeys"][number] => ({
      ...which,
      reportedAt: "2026-12-20T09:00:00Z",
      lastReportedAt: JUST_NOW,
      state,
      confirmation: state === "confirmed" ? { at: "2026-12-20T10:00:00Z", byUserId: null } : null,
    });

    it("says a machine key waits to be confirmed, the first one or a new one", () => {
      const href = "/keys#keys-machine-key";
      expect(lines({ machineKeys: [key(ONE, "pending")] })).toEqual([
        ["The machine's key waits to be confirmed.", href],
      ]);
      expect(lines({ machineKeys: [key(ONE, "confirmed"), key(TWO, "pending")] })).toEqual([
        ["The machine reported a new key, which waits to be confirmed.", href],
      ]);
      expect(lines({ machineKeys: [key(ONE, "pending"), key(TWO, "pending")] })).toEqual([
        ["2 machine keys wait to be confirmed.", href],
      ]);
      expect(items({ machineKeys: [key(ONE, "confirmed"), key(TWO, "dismissed")] })).toEqual([]);
    });

    describe("the provider key", () => {
      const gateway = {
        ...settings,
        gateway: {
          baseUrl: "https://api.together.xyz/v1",
          models: [{ alias: "glm", model: "zai-org/GLM-5" }],
        },
      };
      const tested = (test: SecretTest, source: "dashboard" | "machine" = "dashboard") => ({
        settings: gateway,
        applied: gateway,
        machineKeys: [key(ONE, "confirmed")],
        providerKey:
          source === "machine"
            ? null
            : {
                version: 3,
                fingerprint: ONE.fingerprint,
                destination: "api.together.xyz",
                savedAt: "2026-12-20T11:00:00Z",
                removedAt: null,
              },
        reportedSecrets: {
          at: JUST_NOW,
          secrets: [
            {
              kind: "provider_key" as const,
              name: "gateway",
              source,
              version: source === "machine" ? null : 3,
              state: "applied" as const,
              test,
            },
          ],
        },
      });
      const href = "/keys#keys-provider-key";

      it.each(["dashboard", "machine"] as const)(
        "says the provider refused it, or cannot be reached (key set in the %s)",
        (source) => {
          expect(
            lines(tested({ result: "refused", http_status: 401, code: null }, source)),
          ).toEqual([["The provider refused its key: api.together.xyz answered HTTP 401.", href]]);
          expect(lines(tested({ result: "unreachable" }, source))).toEqual([
            ["The machine reported that it cannot reach the provider, api.together.xyz.", href],
          ]);
        },
      );

      it("says nothing of a key that works, or of a provider that is only busy or failing", () => {
        expect(items(tested({ result: "valid" }))).toEqual([]);
        expect(items(tested({ result: "refused", http_status: 429, code: null }))).toEqual([]);
        expect(items(tested({ result: "refused", http_status: 503, code: null }))).toEqual([]);
      });
    });

    it("says which repository has no key, and which one's host refuses it", () => {
      const url = (name: string) => `https://github.com/acme/${name}.git`;
      const withRepos = {
        ...settings,
        roles: [
          role("backend", [], [url("api"), url("web"), url("ok"), url("old")]),
          role("data", [], [url("api"), url("slow"), url("new")]),
        ],
      };
      const repos: AttentionFacts["repos"] = [
        { url: url("api"), key_present: false, access: "none" },
        { url: url("web"), key_present: true, access: "unauthorized" },
        { url: url("ok"), key_present: true, access: "ok" },
        // An agent from before it reported the host's answer.
        { url: url("old"), key_present: false },
        { url: url("slow"), key_present: true, access: "unreachable" },
        // No role uses it any more.
        { url: url("gone"), key_present: true, access: "unauthorized" },
      ];
      const href = "/keys#keys-repositories";
      expect(lines({ settings: withRepos, applied: withRepos, repos })).toEqual([
        ["The repository github.com/acme/api has no deploy key yet.", href],
        ["The repository github.com/acme/web: its host refused the machine's deploy key.", href],
        ["The repository github.com/acme/old has no deploy key yet.", href],
      ]);
    });
  });

  describe("blocked hosts", () => {
    const refused = (pod: string, host: string, last = "2026-12-29T09:00:00Z") => ({
      pod,
      host,
      count: 4,
      first: "2026-12-28T09:00:00Z",
      last,
    });
    const blockedHosts = [
      refused("alice-api", "crates.io"),
      refused("carol-api", "crates.io"),
      refused("alice-api", "pastebin.com"),
      refused("bob-web", "pypi.org"),
    ];
    const facts = { settings, applied: settings, blockedHosts };

    it("counts them per role, a host once however many pods asked for it", () => {
      expect(lines(facts)).toEqual([
        ["2 blocked hosts for the role backend: allow or dismiss them.", "/roles#blocked-backend"],
        ["1 blocked host for the role data: allow or dismiss it.", "/roles#blocked-data"],
      ]);
    });

    it("does not count a dismissed host, until it is refused again after that", () => {
      const dismissals = [{ role: "data", host: "pypi.org", through: "2026-12-29T09:00:00Z" }];
      const only = { ...facts, blockedHosts: [refused("bob-web", "pypi.org")], dismissals };
      expect(items(only)).toEqual([]);
      expect(
        items({ ...only, blockedHosts: [refused("bob-web", "pypi.org", "2026-12-29T09:05:00Z")] }),
      ).toHaveLength(1);
    });

    it("does not count a host the role allows, even before the machine applied it", () => {
      const allowed = { ...settings, roles: [role("backend"), role("data", ["pypi.org"])] };
      const only = { settings: allowed, blockedHosts: [refused("bob-web", "pypi.org")] };
      expect(items({ ...only, applied: allowed })).toEqual([]);
      expect(items({ ...only, applied: settings })).toEqual([]);
    });
  });

  describe("an update", () => {
    const release = { running: "1.4.0", offered: "1.5.0", target: null, targetAt: null };

    it("is last, whatever else is wrong", () => {
      expect(lines({ release, lastSeenAt: "2026-12-29T10:00:00Z" })).toEqual([
        ["The machine is offline: it last reported 2 h ago.", "#timeline-heading"],
        ["An update is available: release 1.5.0.", "#release-heading"],
      ]);
    });

    it("is not listed once it was asked for", () => {
      expect(
        items({ release: { ...release, target: "1.5.0", targetAt: "2026-12-29T11:00:00Z" } }),
      ).toEqual([]);
    });

    it("is not listed for a machine that never reported: what it runs is not known yet", () => {
      const unknown = { ...release, running: null };
      expect(items({ state: "connected", report: null, release: unknown })).toEqual([]);
      // An agent from before releases does report, without one: it is worth updating.
      expect(items({ release: unknown }).map((item) => item.kind)).toEqual(["update"]);
    });

    it("is listed when an older release was asked for and the machine still does not run it", () => {
      const older = { ...release, target: "1.4.1", targetAt: "2026-12-20T11:00:00Z" };
      expect(items({ release: older }).map((item) => item.kind)).toEqual(["update"]);
    });
  });

  describe("an installation with nothing to act on", () => {
    const everything: Partial<AttentionFacts> = {
      state: "error",
      report: {
        error: { code: "helm_failed" },
        selfcheck: { passed: 0, failed: 2, skipped: 0, lockdown_enabled: false, checks: [] },
      },
      pods: [{ id: "bob-web", state: "failed", reason: "An image could not be pulled." }],
      release: { running: "1.4.0", offered: "1.5.0", target: null, targetAt: null },
    };

    it("lists nothing once its access was revoked", () => {
      expect(items(everything)).not.toEqual([]);
      expect(items({ ...everything, revoked: true })).toEqual([]);
    });

    it("lists nothing before a machine was connected", () => {
      const release = { running: null, offered: "1.5.0", target: null, targetAt: null };
      expect(items({ state: "pending", lastSeenAt: null, report: null, release })).toEqual([]);
    });
  });
});

describe("attentionCounts", () => {
  it("is all zero when the list is empty", () => {
    expect(attentionCounts([])).toEqual({ problems: 0, blockedHosts: 0, keys: 0 });
  });

  it("counts the hosts for Roles, the keys for Keys & access, and the problems of the list", () => {
    const refused = (pod: string, host: string) => ({
      pod,
      host,
      count: 1,
      first: "2026-12-28T09:00:00Z",
      last: "2026-12-29T09:00:00Z",
    });
    const api = "https://github.com/acme/api.git";
    const web = "https://github.com/acme/web.git";
    const withRepos = { ...settings, roles: [role("backend", [], [api, web]), role("data")] };
    const list = items({
      settings: withRepos,
      applied: withRepos,
      pods: [
        { id: "bob-web", state: "failed", reason: "An image could not be pulled." },
        { id: "alice-api", state: "ready", reason: null, budget_reached: true },
      ],
      repos: [
        { url: api, key_present: true, access: "unauthorized" },
        { url: web, key_present: false, access: "none" },
      ],
      blockedHosts: [
        refused("alice-api", "crates.io"),
        refused("alice-api", "pastebin.com"),
        refused("bob-web", "pypi.org"),
      ],
      release: { running: "1.4.0", offered: "1.5.0", target: null, targetAt: null },
    });

    // A failed pod, two repositories, two roles with blocked hosts and a spend limit. The spend limit
    // is fixed on the Roles page but is no blocked host, and the update is no problem.
    expect(list).toHaveLength(7);
    expect(attentionCounts(list)).toEqual({ problems: 6, blockedHosts: 3, keys: 2 });
  });
});
