import { beforeEach, describe, expect, it, vi } from "vitest";

import type { StatusRequest } from "@/lib/contracts";

let result: { data: unknown; error: unknown } = { data: true, error: null };
const rpcCalls: { name: string; args: Record<string, unknown> }[] = [];
vi.mock("./admin-client", () => ({
  createAdminClient: () => ({
    rpc: async (name: string, args: Record<string, unknown>) => {
      rpcCalls.push({ name, args });
      return result;
    },
  }),
}));

import { STATUS_REPORTS_KEPT, recordAgentStatus } from "./agent-status";
import { generateToken } from "./tokens";

const INSTALLATION = "2d8ce4b6-5d9a-4f9e-8f4e-7c3b2a9d1e33";

const report = (overrides: Partial<StatusRequest> = {}): StatusRequest => ({
  applied_version: 4,
  state: "ok",
  error: null,
  agent_version: "0.3.1",
  chart_version: "1.2.0",
  selfcheck: {
    passed: 12,
    failed: 0,
    skipped: 1,
    lockdown_enabled: true,
    checks: [{ name: "chat app -> internet is blocked", result: "pass" }],
  },
  ...overrides,
});

beforeEach(() => {
  rpcCalls.length = 0;
  result = { data: true, error: null };
});

describe("recordAgentStatus", () => {
  it("keeps the newest 500 reports", () => {
    expect(STATUS_REPORTS_KEPT).toBe(500);
  });

  it("hands the report of that installation to the database function, in one call", async () => {
    await expect(recordAgentStatus(INSTALLATION, report())).resolves.toBe("recorded");
    expect(rpcCalls).toEqual([
      {
        name: "record_agent_status",
        args: {
          p_installation_id: INSTALLATION,
          p_applied_version: 4,
          p_state: "ok",
          p_error: null,
          p_agent_version: "0.3.1",
          p_chart_version: "1.2.0",
          p_selfcheck: report().selfcheck,
          p_keep: 500,
          p_hardware: null,
          p_chat_url: null,
          p_mode: null,
          p_release_version: null,
          p_pods: null,
          p_usage: null,
          p_previews: null,
          p_repos: null,
          p_machine_key: null,
          p_secrets: null,
          p_blocked: null,
        },
      },
    ]);
  });

  it("passes the agent's error through with its code and message", async () => {
    const error = { code: "model_download_failed", message: "disk full" };
    await recordAgentStatus(INSTALLATION, report({ state: "error", error }));
    expect(rpcCalls[0].args.p_error).toEqual(error);
    expect(rpcCalls[0].args.p_state).toBe("error");
  });

  it("passes the hardware facts through, and null for an agent that sends none", async () => {
    const hardware = {
      ram_mb: 16384,
      disk_free_mb: 90000,
      cpu_cores: 8,
      gpu_count: 0,
      gpu_memory_mb: 0,
    };
    await recordAgentStatus(INSTALLATION, report({ hardware }));
    expect(rpcCalls[0].args.p_hardware).toEqual(hardware);
    await recordAgentStatus(INSTALLATION, report());
    expect(rpcCalls[1].args.p_hardware).toBeNull();
  });

  describe("the model gateway's usage", () => {
    const usage = [
      {
        day: "2026-11-18",
        pod: "alice-backend",
        role: "backend",
        model: "qwen3-coder",
        requests: 3,
        input_tokens: 1200,
        output_tokens: 300,
      },
    ];

    it("is handed to the database as reported", async () => {
      await recordAgentStatus(INSTALLATION, report({ usage }));
      expect(rpcCalls[0].args.p_usage).toEqual(usage);
    });

    it("is null for an agent that sends none, which leaves what is stored alone", async () => {
      await recordAgentStatus(INSTALLATION, report());
      expect(rpcCalls[0].args.p_usage).toBeNull();
    });
  });

  describe("the previews", () => {
    const previews = [
      {
        id: "pv3k9q2m7x0a",
        generation: 3,
        state: "failed" as const,
        reason: "setup_failed" as const,
        step: 2,
        config: { port: 3000, postgres: true, steps: 3 },
      },
      { id: "pv0b1c2d3e4f", generation: 1, state: "running" as const, reason: null },
    ];

    it("are handed to the database as reported", async () => {
      await recordAgentStatus(INSTALLATION, report({ previews }));
      expect(rpcCalls[0].args.p_previews).toEqual(previews);
    });

    it("are null for an agent that sends none, which leaves the stored ones alone", async () => {
      await recordAgentStatus(INSTALLATION, report());
      expect(rpcCalls[0].args.p_previews).toBeNull();
    });
  });

  describe("the chat address", () => {
    const record = async (chat_url?: string) => {
      rpcCalls.length = 0;
      await recordAgentStatus(INSTALLATION, report({ chat_url }));
      return rpcCalls[0].args.p_chat_url;
    };

    it("is stored when the machine reports a local address", async () => {
      for (const url of [
        "http://192.168.252.19:30080",
        "http://10.0.0.5:30080",
        "http://172.16.4.2:30080",
        "http://172.31.255.1:30080",
        "http://chat-box.local:30080/",
        "http://[fd12:3456:789a::1]:30080",
      ]) {
        expect(await record(url), url).toBe(url);
      }
    });

    it("is null for an agent that sends none, which leaves the stored value alone", async () => {
      expect(await record(undefined)).toBeNull();
    });

    it.each([
      ["a public address", "http://203.0.113.9:30080"],
      ["a public name", "https://evil.example.com/"],
      ["a name that only ends like a local one", "http://x.local.evil.com/"],
      ["an address just outside 172.16.0.0/12", "http://172.32.0.1:30080"],
      ["an address just outside 192.168.0.0/16", "http://192.169.0.1:30080"],
      ["a local name inside the login part", "http://192.168.1.2@evil.com/"],
    ])("is not stored for %s", async (_name, url) => {
      expect(await record(url)).toBeNull();
    });
  });

  describe("the pods", () => {
    const ssh = {
      host: "192.168.1.20",
      port: 30100,
      fingerprint: "SHA256:uNiVztksCsDhcc0u9e8BujQXVUpKZIDTMczCvj3tD2s",
    };
    const record = async (pods?: StatusRequest["pods"]) => {
      rpcCalls.length = 0;
      await recordAgentStatus(INSTALLATION, report({ mode: "workspaces", pods }));
      return rpcCalls[0].args.p_pods;
    };

    it("are stored as reported, with how to reach each one over SSH", async () => {
      const pods: StatusRequest["pods"] = [
        { id: "alice-backend", state: "ready", reason: null, ssh },
        { id: "bob-data", state: "creating", reason: null, ssh: null },
        { id: "carol-web", state: "failed", reason: "An image could not be pulled." },
      ];
      expect(await record(pods)).toEqual([
        { id: "alice-backend", state: "ready", reason: null, ssh },
        { id: "bob-data", state: "creating", reason: null, ssh: null },
        { id: "carol-web", state: "failed", reason: "An image could not be pulled.", ssh: null },
      ]);
    });

    it("are null for an agent that sends none, which leaves the stored pods alone", async () => {
      expect(await record(undefined)).toBeNull();
      expect(await record([])).toEqual([]);
    });

    it.each([
      ["a public address", "203.0.113.9"],
      ["a public name", "pods.example.com"],
    ])("lose their SSH details when the host is %s", async (_name, host) => {
      const pods = await record([{ id: "a", state: "ready", reason: null, ssh: { ...ssh, host } }]);
      expect(pods).toEqual([{ id: "a", state: "ready", reason: null, ssh: null }]);
    });

    it("keep each pod's agent actions, and nothing for a pod with none (#316)", async () => {
      const actions = { count: 12, last: "2026-12-29T09:00:01Z", tool: "Bash" };
      const pods = await record([
        { id: "a", state: "ready", reason: null, ssh: null, actions },
        { id: "b", state: "ready", reason: null, ssh: null },
      ]);
      expect(pods).toEqual([
        { id: "a", state: "ready", reason: null, ssh: null, actions },
        { id: "b", state: "ready", reason: null, ssh: null },
      ]);
    });

    it("keep each pod's MCP calls, and nothing for a pod with none (#349)", async () => {
      const mcp = {
        count: 4,
        blocked: 1,
        last: "2026-12-29T09:00:03Z",
        server: "linear",
        tool: "delete_issue",
      };
      const pods = await record([
        { id: "a", state: "ready", reason: null, ssh: null, mcp },
        { id: "b", state: "ready", reason: null, ssh: null },
      ]);
      expect(pods).toEqual([
        { id: "a", state: "ready", reason: null, ssh: null, mcp },
        { id: "b", state: "ready", reason: null, ssh: null },
      ]);
    });

    it("keep that a pod reached its spend limit, and nothing for one that has not (#189)", async () => {
      const pods = await record([
        { id: "a", state: "ready", reason: null, ssh: null, budget_reached: true },
        { id: "b", state: "ready", reason: null, ssh: null },
      ]);
      expect(pods).toEqual([
        { id: "a", state: "ready", reason: null, ssh: null, budget_reached: true },
        { id: "b", state: "ready", reason: null, ssh: null },
      ]);
    });

    it("keep a local name", async () => {
      const local = { ...ssh, host: "pods-box.lan" };
      const pods = await record([{ id: "a", state: "ready", reason: null, ssh: local }]);
      expect(pods).toEqual([{ id: "a", state: "ready", reason: null, ssh: local }]);
    });
  });

  it("passes the mode through, and null for an agent that sends none", async () => {
    await recordAgentStatus(INSTALLATION, report({ mode: "workspaces" }));
    await recordAgentStatus(INSTALLATION, report());
    expect(rpcCalls.map((call) => call.args.p_mode)).toEqual(["workspaces", null]);
  });

  it("passes the running release through, and null for an agent that sends none", async () => {
    await recordAgentStatus(INSTALLATION, report({ release_version: "0.6.0" }));
    await recordAgentStatus(INSTALLATION, report());
    expect(rpcCalls.map((call) => call.args.p_release_version)).toEqual(["0.6.0", null]);
  });

  it("allows a report with no applied version yet", async () => {
    await recordAgentStatus(INSTALLATION, report({ applied_version: null }));
    expect(rpcCalls[0].args.p_applied_version).toBeNull();
  });

  it("says unknown_version when the database refuses the applied version", async () => {
    result = { data: false, error: null };
    await expect(recordAgentStatus(INSTALLATION, report())).resolves.toBe("unknown_version");
  });

  it("removes a token or key from free text before it is stored", async () => {
    const token = generateToken("enr_").plain;
    const key = generateToken("agk_").plain;
    await recordAgentStatus(
      INSTALLATION,
      report({
        state: "error",
        error: { code: "bad_token", message: `rejected ${token}` },
        selfcheck: {
          passed: 0,
          failed: 1,
          skipped: 0,
          lockdown_enabled: true,
          checks: [{ name: `check with ${key}`, result: "fail" }],
        },
      }),
    );
    const stored = JSON.stringify(rpcCalls[0].args);
    expect(stored).not.toContain(token.slice(4));
    expect(stored).not.toContain(key.slice(4));
  });

  describe("the machine key", () => {
    const machineKey = {
      recipient: "age17skzq8ksmgm688agygthln8657rsne7m3cn8dau4gmnaxy4ytuzq6mvg9a",
      fingerprint: "1621 f426 e5da ea78 8939 9243 1d76 9033",
    };

    it("is handed to the database as reported: public, nothing to redact", async () => {
      await recordAgentStatus(INSTALLATION, report({ machine_key: machineKey }));
      expect(rpcCalls[0].args.p_machine_key).toEqual(machineKey);
    });

    it("is null for an agent that sends none, which leaves the stored key alone", async () => {
      await recordAgentStatus(INSTALLATION, report());
      expect(rpcCalls[0].args.p_machine_key).toBeNull();
    });
  });

  describe("the sealed secrets", () => {
    const secrets = [
      { kind: "provider_key", name: "gateway", version: 3, state: "applied" as const },
    ];

    it("are handed to the database as reported: names, numbers and fixed words", async () => {
      await recordAgentStatus(INSTALLATION, report({ secrets }));
      expect(rpcCalls[0].args.p_secrets).toEqual(secrets);
    });

    it("are null for an agent that sends none, which leaves the stored ones alone", async () => {
      await recordAgentStatus(INSTALLATION, report());
      expect(rpcCalls[0].args.p_secrets).toBeNull();
    });
  });

  describe("the blocked hosts", () => {
    const blocked = [
      {
        pod: "alice-backend",
        host: "crates.io",
        count: 3,
        first: "2026-12-19T08:00:00Z",
        last: "2026-12-20T09:30:00Z",
      },
    ];

    it("are handed to the database as reported: pod ids, host names, counts and times", async () => {
      await recordAgentStatus(INSTALLATION, report({ blocked }));
      expect(rpcCalls[0].args.p_blocked).toEqual(blocked);
    });

    it("are null for an agent that sends none, which leaves the stored ones alone", async () => {
      await recordAgentStatus(INSTALLATION, report());
      expect(rpcCalls[0].args.p_blocked).toBeNull();
    });
  });

  it("throws when the call fails, so the agent is not told its report was refused", async () => {
    result = { data: null, error: { message: "db down" } };
    await expect(recordAgentStatus(INSTALLATION, report())).rejects.toThrow(
      "Could not record the status.",
    );
  });

  it.each([
    ["null", null],
    ["a string", "true"],
    ["a list", [true]],
    ["undefined", undefined],
  ])("throws on an answer it does not understand (%s)", async (_name, data) => {
    result = { data, error: null };
    await expect(recordAgentStatus(INSTALLATION, report())).rejects.toThrow(
      "Could not record the status.",
    );
  });
});
