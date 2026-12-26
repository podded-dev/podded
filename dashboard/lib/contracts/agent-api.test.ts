import { describe, expect, it } from "vitest";

import {
  enrollRequestSchema,
  enrollResponseSchema,
  REPO_ACCESS_STATES,
  releaseResponseSchema,
  settingsQuerySchema,
  settingsResponseSchema,
  statusRequestSchema,
  type StatusRequest,
} from "./agent-api";
import type { Settings } from "./settings";

const settings: Settings = {
  models: {
    chat: [{ alias: "qwen-1.5b", ollama: "qwen2.5:1.5b" }],
    embedding: { alias: "embed", ollama: "nomic-embed-text" },
  },
  groups: [{ alias: "hr", models: ["qwen-1.5b", "embed"] }],
};

function messages(result: { success: boolean; error?: { issues: { message: string }[] } }) {
  return result.success ? [] : result.error!.issues.map((i) => i.message);
}

describe("enrollRequestSchema", () => {
  const valid = { token: "enr_abc123", agent_version: "0.1.0", chart_version: "0.1.0" };

  it("accepts a valid request", () => {
    expect(enrollRequestSchema.parse(valid)).toEqual(valid);
  });

  it("rejects a token that is not an enrollment token", () => {
    const result = enrollRequestSchema.safeParse({ ...valid, token: "agk_abc123" });
    expect(messages(result)).toContain('The token must start with "enr_".');
  });

  it.each(["token", "agent_version", "chart_version"])("requires %s", (field) => {
    const body: Record<string, string> = { ...valid };
    delete body[field];
    expect(enrollRequestSchema.safeParse(body).success).toBe(false);
  });

  it("rejects unknown fields", () => {
    expect(enrollRequestSchema.safeParse({ ...valid, hostname: "x" }).success).toBe(false);
  });

  it("rejects an oversized token", () => {
    expect(
      enrollRequestSchema.safeParse({ ...valid, token: "enr_" + "x".repeat(200) }).success,
    ).toBe(false);
  });

  it("rejects an oversized version string", () => {
    expect(enrollRequestSchema.safeParse({ ...valid, agent_version: "1".repeat(51) }).success).toBe(
      false,
    );
  });
});

describe("enrollResponseSchema", () => {
  const valid = { installation_id: "0b6ac2f4-3b7e-4d7c-8d2c-5a1f0e7b9c11", agent_key: "agk_xyz" };

  it("accepts a valid response", () => {
    expect(enrollResponseSchema.parse(valid)).toEqual(valid);
  });

  it("requires a uuid and an agent key", () => {
    expect(enrollResponseSchema.safeParse({ ...valid, installation_id: "nope" }).success).toBe(
      false,
    );
    expect(enrollResponseSchema.safeParse({ ...valid, agent_key: "enr_xyz" }).success).toBe(false);
  });

  it("rejects unknown fields", () => {
    expect(enrollResponseSchema.safeParse({ ...valid, extra: 1 }).success).toBe(false);
  });
});

describe("settingsQuerySchema", () => {
  it("accepts no query at all", () => {
    expect(settingsQuerySchema.parse({})).toEqual({});
  });

  it.each([
    ["0", 0],
    ["3", 3],
    ["120", 120],
  ])("reads known_version=%s as the number %d", (raw, expected) => {
    expect(settingsQuerySchema.parse({ known_version: raw })).toEqual({ known_version: expected });
  });

  it.each(["", "abc", "-1", "1.5", "1e3", " 3", "3 "])("rejects known_version=%j", (raw) => {
    const result = settingsQuerySchema.safeParse({ known_version: raw });
    expect(messages(result)).toContain("known_version must be a whole number, 0 or higher.");
  });

  it("rejects unknown query parameters", () => {
    expect(settingsQuerySchema.safeParse({ known_version: "1", extra: "x" }).success).toBe(false);
  });
});

describe("settingsResponseSchema", () => {
  it("accepts a version with valid settings", () => {
    expect(settingsResponseSchema.parse({ version: 4, settings })).toEqual({
      version: 4,
      settings,
    });
  });

  it("accepts the roles and pods of a workspace installation", () => {
    const roles = {
      roles: [{ alias: "backend", repos: [], tools: [], egressHosts: [], mounts: [] }],
      pods: [],
    };
    expect(settingsResponseSchema.parse({ version: 2, settings: roles })).toEqual({
      version: 2,
      settings: roles,
    });
  });

  it("rejects settings that mix both modes", () => {
    const mixed = { ...settings, roles: [], pods: [] };
    expect(settingsResponseSchema.safeParse({ version: 1, settings: mixed }).success).toBe(false);
  });

  it.each([0, -1, 1.5, "4"])("rejects the version %j", (version) => {
    expect(settingsResponseSchema.safeParse({ version, settings }).success).toBe(false);
  });

  it("rejects settings that break a Contract 1 rule", () => {
    const bad = structuredClone(settings);
    bad.groups[0].alias = "webui";
    expect(settingsResponseSchema.safeParse({ version: 1, settings: bad }).success).toBe(false);
  });

  it("rejects unknown fields", () => {
    expect(settingsResponseSchema.safeParse({ version: 1, settings, extra: 1 }).success).toBe(
      false,
    );
  });
});

describe("statusRequestSchema", () => {
  const valid: StatusRequest = {
    applied_version: 4,
    state: "ok",
    error: null,
    agent_version: "0.1.0",
    chart_version: "0.1.0",
    selfcheck: {
      passed: 12,
      failed: 0,
      skipped: 1,
      lockdown_enabled: true,
      checks: [{ name: "chat app -> internet is blocked", result: "pass" }],
    },
  };

  it("accepts the example from the contract", () => {
    expect(statusRequestSchema.parse(valid)).toEqual(valid);
  });

  it.each(["applying", "ok", "error"])("accepts the state %s", (state) => {
    const body: Record<string, unknown> = { ...valid, state };
    body.error = state === "error" ? { code: "model_download_failed", message: "no space" } : null;
    expect(statusRequestSchema.safeParse(body).success).toBe(true);
  });

  it("rejects an unknown state", () => {
    expect(statusRequestSchema.safeParse({ ...valid, state: "done" }).success).toBe(false);
  });

  it("accepts a null applied_version for an agent that has applied nothing yet", () => {
    expect(statusRequestSchema.safeParse({ ...valid, applied_version: null }).success).toBe(true);
  });

  it.each([0, -3, 2.5])("rejects the applied_version %j", (applied_version) => {
    expect(statusRequestSchema.safeParse({ ...valid, applied_version }).success).toBe(false);
  });

  describe("applied_version", () => {
    const base = {
      applied_version: 1,
      state: "ok",
      error: null,
      agent_version: "0.1.0",
      chart_version: "0.1.0",
      selfcheck: { passed: 0, failed: 0, skipped: 0, lockdown_enabled: true, checks: [] },
    };

    it("accepts the largest version the database can hold (a 32-bit integer)", () => {
      expect(statusRequestSchema.safeParse({ ...base, applied_version: 2147483647 }).success).toBe(
        true,
      );
    });

    it("rejects a version above that, which would overflow the database column", () => {
      const result = statusRequestSchema.safeParse({ ...base, applied_version: 2147483648 });
      expect(result.success).toBe(false);
    });
  });

  describe("error", () => {
    it("is required when the state is error", () => {
      const result = statusRequestSchema.safeParse({ ...valid, state: "error", error: null });
      expect(messages(result)).toContain(
        "An error code and message are required when the state is error.",
      );
    });

    it("must be null when the state is not error", () => {
      const result = statusRequestSchema.safeParse({
        ...valid,
        error: { code: "model_download_failed", message: "x" },
      });
      expect(messages(result)).toContain("The error must be null unless the state is error.");
    });

    it("limits the message to 200 characters", () => {
      const body = {
        ...valid,
        state: "error",
        error: { code: "model_download_failed", message: "x".repeat(201) },
      };
      expect(statusRequestSchema.safeParse(body).success).toBe(false);
      body.error.message = "x".repeat(200);
      expect(statusRequestSchema.safeParse(body).success).toBe(true);
    });

    it.each(["Bad Code", "", "UPPER", "x".repeat(65)])("rejects the code %j", (code) => {
      const body = { ...valid, state: "error", error: { code, message: "m" } };
      expect(statusRequestSchema.safeParse(body).success).toBe(false);
    });

    it("rejects unknown fields inside error", () => {
      const body = { ...valid, state: "error", error: { code: "c", message: "m", detail: "d" } };
      expect(statusRequestSchema.safeParse(body).success).toBe(false);
    });
  });

  describe("selfcheck", () => {
    it("accepts a report with lockdown off and a failed check", () => {
      const body = {
        ...valid,
        selfcheck: {
          passed: 11,
          failed: 1,
          skipped: 0,
          lockdown_enabled: false,
          checks: [{ name: "chat app -> internet is blocked", result: "fail" }],
        },
      };
      expect(statusRequestSchema.safeParse(body).success).toBe(true);
    });

    it.each([-1, 1.5])("rejects the count %j", (n) => {
      const body = { ...valid, selfcheck: { ...valid.selfcheck, passed: n } };
      expect(statusRequestSchema.safeParse(body).success).toBe(false);
    });

    it("rejects an unknown check result", () => {
      const body = {
        ...valid,
        selfcheck: { ...valid.selfcheck, checks: [{ name: "x", result: "maybe" }] },
      };
      expect(statusRequestSchema.safeParse(body).success).toBe(false);
    });

    it("allows 50 checks and rejects 51", () => {
      const check = { name: "x", result: "pass" as const };
      const make = (n: number) => ({
        ...valid,
        selfcheck: { ...valid.selfcheck, checks: Array.from({ length: n }, () => check) },
      });
      expect(statusRequestSchema.safeParse(make(50)).success).toBe(true);
      const result = statusRequestSchema.safeParse(make(51));
      expect(messages(result)).toContain("Send at most 50 checks.");
    });

    it("limits a check name to 200 characters", () => {
      const body = {
        ...valid,
        selfcheck: { ...valid.selfcheck, checks: [{ name: "x".repeat(201), result: "pass" }] },
      };
      expect(statusRequestSchema.safeParse(body).success).toBe(false);
    });

    it("rejects unknown fields in selfcheck and in a check", () => {
      expect(
        statusRequestSchema.safeParse({ ...valid, selfcheck: { ...valid.selfcheck, extra: 1 } })
          .success,
      ).toBe(false);
      expect(
        statusRequestSchema.safeParse({
          ...valid,
          selfcheck: {
            ...valid.selfcheck,
            checks: [{ name: "x", result: "pass", output: "secret" }],
          },
        }).success,
      ).toBe(false);
    });
  });

  it("rejects unknown top-level fields, such as anything that could carry client content", () => {
    for (const field of ["prompt", "message", "hostname", "users"]) {
      expect(statusRequestSchema.safeParse({ ...valid, [field]: "x" }).success).toBe(false);
    }
  });

  describe("chat_url (optional, an address and nothing else)", () => {
    const parse = (url: unknown) => statusRequestSchema.safeParse({ ...valid, chat_url: url });

    it("accepts a report without it, and with an http or https address", () => {
      expect(statusRequestSchema.safeParse(valid).success).toBe(true);
      expect(parse("http://192.168.252.19:30080").success).toBe(true);
      expect(parse("https://chat.example.com/").success).toBe(true);
    });

    it.each([
      ["another scheme", "javascript:alert(1)"],
      ["no scheme", "192.168.252.19:30080"],
      ["a login in the address", "http://admin:secret@192.168.252.19"],
      ["spaces around it", " http://192.168.252.19:30080 "],
      ["a space inside", "http://192.168.252.19 :30080"],
      ["more than 200 characters", `http://192.168.252.19/${"a".repeat(200)}`],
      ["an empty text", ""],
      ["a number", 42],
      ["null", null],
    ])("refuses %s", (_name, url) => {
      expect(parse(url).success).toBe(false);
    });
  });

  describe("repos (optional, whether each repository has its deploy key on the machine)", () => {
    const repo = { url: "https://github.com/acme/api.git", key_present: true };
    const parse = (repos: unknown) => statusRequestSchema.safeParse({ ...valid, repos }).success;

    it("accepts a report without it, and with addresses and yes or no", () => {
      expect(statusRequestSchema.safeParse(valid).success).toBe(true);
      expect(parse([repo, { url: "https://gitlab.com/acme/web", key_present: false }])).toBe(true);
      expect(parse([])).toBe(true);
    });

    it("accepts the public key and each access state, beside key_present", () => {
      for (const access of REPO_ACCESS_STATES) {
        expect(parse([{ ...repo, public_key: "ssh-ed25519 AAAA", access }])).toBe(true);
      }
    });

    it.each([
      ["the key itself", [{ ...repo, key: "-----BEGIN OPENSSH PRIVATE KEY-----" }]],
      ["text for yes", [{ ...repo, key_present: "yes" }]],
      ["an access outside the four states", [{ ...repo, access: "denied" }]],
      ["a public key that is not text", [{ ...repo, public_key: 42 }]],
      ["an empty public key", [{ ...repo, public_key: "" }]],
      ["an address that is not a role's", [{ ...repo, url: "git@github.com:acme/api.git" }]],
      ["an address with a token", [{ ...repo, url: "https://x:token@github.com/acme/api.git" }]],
      ["a repository twice", [repo, repo]],
      [
        "more than 500",
        Array.from({ length: 501 }, (_, i) => ({ ...repo, url: `https://github.com/a/r${i}` })),
      ],
    ])("refuses %s", (_name, repos) => {
      expect(parse(repos)).toBe(false);
    });
  });

  describe("mode (optional, chat or workspaces)", () => {
    const parse = (mode: unknown) => statusRequestSchema.safeParse({ ...valid, mode });

    it("accepts a report without it, and with either mode", () => {
      expect(statusRequestSchema.safeParse(valid).success).toBe(true);
      expect(parse("chat").success).toBe(true);
      expect(parse("workspaces").success).toBe(true);
    });

    it.each([
      ["another word", "pods"],
      ["capitals", "Chat"],
      ["an empty text", ""],
      ["null", null],
    ])("refuses %s", (_name, mode) => {
      expect(parse(mode).success).toBe(false);
    });
  });

  describe("release_version (optional: the release the machine runs)", () => {
    const parse = (release_version: unknown) =>
      statusRequestSchema.safeParse({ ...valid, release_version });

    it("accepts a report without it: an agent from before updates does not send it", () => {
      expect(statusRequestSchema.safeParse(valid).success).toBe(true);
    });

    it("accepts a version", () => {
      expect(parse("0.6.0").success).toBe(true);
      expect(parse("1.0.0-rc.1").success).toBe(true);
    });

    it.each([
      ["an empty text", ""],
      ["null", null],
      ["a number", 6],
      ["an oversized string", "1".repeat(51)],
    ])("refuses %s", (_name, value) => {
      expect(parse(value).success).toBe(false);
    });
  });

  describe("hardware (optional, numbers only)", () => {
    const hardware = {
      ram_mb: 16384,
      disk_free_mb: 90000,
      cpu_cores: 8,
      gpu_count: 0,
      gpu_memory_mb: 0,
    };
    const parse = (h: unknown) => statusRequestSchema.safeParse({ ...valid, hardware: h }).success;

    it("accepts a report without it, and one with it", () => {
      expect(statusRequestSchema.safeParse(valid).success).toBe(true);
      expect(parse(hardware)).toBe(true);
      expect(parse({ ...hardware, gpu_count: 2, gpu_memory_mb: 0 })).toBe(true); // memory unknown
    });

    it.each([
      ["a missing field", { ram_mb: 1 }],
      ["an extra field", { ...hardware, hostname: "x" }],
      ["text", { ...hardware, cpu_cores: "8" }],
      ["a fraction", { ...hardware, ram_mb: 1.5 }],
      ["no memory", { ...hardware, ram_mb: 0 }],
      ["negative disk", { ...hardware, disk_free_mb: -1 }],
      ["no CPU", { ...hardware, cpu_cores: 0 }],
      ["too many CPUs", { ...hardware, cpu_cores: 5000 }],
      ["too much memory", { ...hardware, ram_mb: 16_777_217 }],
      ["GPU memory without a GPU", { ...hardware, gpu_memory_mb: 1 }],
      ["null", null],
    ])("rejects %s", (_name, h) => {
      expect(parse(h)).toBe(false);
    });
  });

  describe("pods[].ssh (optional, how to reach the pod)", () => {
    const ssh = {
      host: "192.168.1.20",
      port: 30100,
      fingerprint: "SHA256:uNiVztksCsDhcc0u9e8BujQXVUpKZIDTMczCvj3tD2s",
    };
    const parse = (value: unknown) =>
      statusRequestSchema.safeParse({
        ...valid,
        pods: [{ id: "dan-api", state: "ready", reason: null, ssh: value }],
      }).success;

    it("accepts a pod without it, with null, and with an address, a port and a fingerprint", () => {
      expect(
        statusRequestSchema.safeParse({
          ...valid,
          pods: [{ id: "dan-api", state: "ready", reason: null }],
        }).success,
      ).toBe(true);
      expect(parse(null)).toBe(true);
      expect(parse(ssh)).toBe(true);
      expect(parse({ ...ssh, host: "pods.acme.lan" })).toBe(true);
    });

    it.each([
      ["a user in the host", { ...ssh, host: "dev@192.168.1.20" }],
      ["an ssh option as the host", { ...ssh, host: "-oProxyCommand=sh" }],
      ["a port in the host", { ...ssh, host: "192.168.1.20:22" }],
      ["a space in the host", { ...ssh, host: "192.168.1.20 x" }],
      ["capitals in the host", { ...ssh, host: "Pods.lan" }],
      ["port 0", { ...ssh, port: 0 }],
      ["a port above 65535", { ...ssh, port: 65536 }],
      ["an MD5 fingerprint", { ...ssh, fingerprint: "MD5:16:27:ac:a5:76:28:2d:36:63:1b:56:4d" }],
      ["a short fingerprint", { ...ssh, fingerprint: "SHA256:abc" }],
      ["a missing field", { host: ssh.host, port: ssh.port }],
      ["an extra field", { ...ssh, user: "root" }],
    ])("refuses %s", (_name, value) => {
      expect(parse(value)).toBe(false);
    });
  });

  it("rejects an oversized version string", () => {
    expect(statusRequestSchema.safeParse({ ...valid, chart_version: "1".repeat(51) }).success).toBe(
      false,
    );
  });
});

describe("releaseResponseSchema", () => {
  const valid = {
    version: "0.6.0",
    sha256: "0123456789abcdef".repeat(4),
    url: "https://releases.example.com/private-ai/v0.6.0/private-ai-0.6.0.tar.gz",
  };

  it("accepts the release the dashboard offers", () => {
    expect(releaseResponseSchema.parse(valid)).toEqual(valid);
  });

  it.each([
    ["a version with a v", { ...valid, version: "v0.6.0" }],
    ["a two-part version", { ...valid, version: "0.6" }],
    ["a version with a shell command", { ...valid, version: "0.6.0; id" }],
    ["an uppercase checksum", { ...valid, sha256: "0123456789ABCDEF".repeat(4) }],
    ["a short checksum", { ...valid, sha256: "abc" }],
    ["an http url", { ...valid, url: valid.url.replace("https:", "http:") }],
    ["a url with a space", { ...valid, url: valid.url.replace("/v0.6.0", "/v 0.6.0") }],
    ["a missing field", { version: valid.version, sha256: valid.sha256 }],
    ["an extra field", { ...valid, token: "agk_x" }],
  ])("refuses %s", (_name, body) => {
    expect(releaseResponseSchema.safeParse(body).success).toBe(false);
  });
});
