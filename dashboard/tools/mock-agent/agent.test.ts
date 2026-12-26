// The mock agent against a fake dashboard. Requests are checked with the real zod schemas and the
// responses come from the shared fixtures in `contract/`, so the mock cannot drift from Contract 2.
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { enrollRequestSchema, statusRequestSchema } from "@/lib/contracts";
import { readJsonFixture } from "@/lib/render/golden.test-helper";

import { createMockAgent, RELEASE_VERSION, parseArgs } from "./agent.mjs";

type Status = {
  state: string;
  applied_version: number | null;
  error: { code: string; message: string } | null;
  selfcheck: { failed: number; lockdown_enabled: boolean; checks: { result: string }[] };
  hardware?: unknown;
  chat_url?: unknown;
  mode?: unknown;
  release_version?: unknown;
};
type Call = { method: string; path: string; auth?: string; body?: unknown };

const enrollResponse = readJsonFixture("api/enroll-response.json") as { agent_key: string };
const settingsResponse = readJsonFixture("api/settings-response.json") as { version: number };

let server: Server;
let url: string;
let calls: Call[];
let dir: string;
// What the fake dashboard answers to GET /api/agent/settings, per call, in order.
let settingsAnswers: { status: number; body?: unknown }[];
// What it answers to GET /api/agent/release. 204 (nothing chosen) unless a test sets one.
let releaseAnswer: { status: number; body?: unknown };

const readBody = (req: IncomingMessage) =>
  new Promise<string>((resolve) => {
    let data = "";
    req.on("data", (c) => (data += c));
    req.on("end", () => resolve(data));
  });

beforeEach(async () => {
  calls = [];
  settingsAnswers = [];
  releaseAnswer = { status: 204 };
  dir = mkdtempSync(join(tmpdir(), "mock-agent-"));
  server = createServer(async (req, res) => {
    const raw = await readBody(req);
    const u = new URL(req.url!, "http://x");
    calls.push({
      method: req.method!,
      path: u.pathname + u.search,
      auth: req.headers.authorization,
      body: raw ? JSON.parse(raw) : undefined,
    });
    if (u.pathname === "/api/agent/enroll") {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(enrollResponse));
    } else if (u.pathname === "/api/agent/settings") {
      const answer = settingsAnswers.shift() ?? { status: 304 };
      res.statusCode = answer.status;
      if (answer.body) res.setHeader("content-type", "application/json");
      res.end(answer.body ? JSON.stringify(answer.body) : undefined);
    } else if (u.pathname === "/api/agent/release") {
      res.statusCode = releaseAnswer.status;
      if (releaseAnswer.body) res.setHeader("content-type", "application/json");
      res.end(releaseAnswer.body ? JSON.stringify(releaseAnswer.body) : undefined);
    } else {
      res.statusCode = 204;
      res.end();
    }
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await new Promise((r) => server.close(r));
  rmSync(dir, { recursive: true, force: true });
});

const make = (options: Record<string, unknown> = {}) => {
  const lines: string[] = [];
  const agent = createMockAgent({
    url,
    token: "enr_example0123456789",
    statePath: join(dir, ".mock-agent.json"),
    applyDelayMs: 0,
    log: (line: string) => lines.push(line),
    ...options,
  });
  return { agent, lines };
};

const statuses = () =>
  calls.filter((c) => c.path === "/api/agent/status").map((c) => c.body as Status);

describe("enroll", () => {
  it("sends a valid enrollment and saves the key, not the token", async () => {
    const { agent, lines } = make();
    await agent.enroll();

    const [call] = calls;
    expect(call).toMatchObject({ method: "POST", path: "/api/agent/enroll" });
    expect(enrollRequestSchema.safeParse(call.body).success).toBe(true);
    const saved = JSON.parse(readFileSync(join(dir, ".mock-agent.json"), "utf8"));
    expect(saved.agent_key).toBe(enrollResponse.agent_key);
    expect(JSON.stringify(saved)).not.toContain("enr_");
    expect(lines.join("\n")).not.toContain(enrollResponse.agent_key);
  });

  it("reuses a saved key when no token is given", async () => {
    await make().agent.enroll();
    calls = [];
    const { agent } = make({ token: undefined });
    await agent.enroll();
    expect(calls).toEqual([]);
  });

  it("replaces a saved key when a token is given", async () => {
    await make().agent.enroll();
    calls = [];
    await make().agent.enroll();
    expect(calls).toHaveLength(1);
  });

  it("fails when there is neither a key nor a token", async () => {
    const { agent } = make({ token: undefined });
    await expect(agent.enroll()).rejects.toThrow(/token/);
  });

  it("fails clearly when the token is refused", async () => {
    server.removeAllListeners("request");
    server.on("request", (_req, res) => {
      res.statusCode = 401;
      res.end();
    });
    await expect(make().agent.enroll()).rejects.toThrow(/401/);
    expect(existsSync(join(dir, ".mock-agent.json"))).toBe(false);
  });
});

describe("poll", () => {
  it("polls with the key and known_version 0, and does nothing on 304 and 204", async () => {
    const { agent } = make();
    await agent.enroll();
    calls = [];
    settingsAnswers = [{ status: 304 }, { status: 204 }];
    expect(await agent.poll()).toBe("idle");
    expect(await agent.poll()).toBe("idle");
    expect(calls.map((c) => [c.path, c.auth])).toEqual([
      ["/api/agent/release", `Bearer ${enrollResponse.agent_key}`],
      ["/api/agent/settings?known_version=0", `Bearer ${enrollResponse.agent_key}`],
      ["/api/agent/release", `Bearer ${enrollResponse.agent_key}`],
      ["/api/agent/settings?known_version=0", `Bearer ${enrollResponse.agent_key}`],
    ]);
    expect(statuses()).toEqual([]);
  });

  it("says what release it was told to install, and keeps running its own", async () => {
    const { agent, lines } = make();
    await agent.enroll();
    releaseAnswer = {
      status: 200,
      body: readJsonFixture("api/release-response.json"),
    };
    await agent.poll();
    expect(lines.join("\n")).toContain("told to install release 0.6.0");
  });

  it("says nothing when it is already running the release it is offered", async () => {
    const { agent, lines } = make();
    await agent.enroll();
    releaseAnswer = {
      status: 200,
      body: {
        ...(readJsonFixture("api/release-response.json") as object),
        version: RELEASE_VERSION,
      },
    };
    await agent.poll();
    expect(lines.join("\n")).not.toContain("told to install");
  });

  it("reports applying then ok with an all-pass selfcheck on a new version", async () => {
    const { agent } = make();
    await agent.enroll();
    calls = [];
    settingsAnswers = [{ status: 200, body: settingsResponse }];
    expect(await agent.poll()).toBe("applied");

    const [applying, ok] = statuses();
    for (const s of [applying, ok]) expect(statusRequestSchema.safeParse(s).success).toBe(true);
    expect(applying).toMatchObject({ state: "applying", applied_version: null, error: null });
    expect(ok).toMatchObject({
      state: "ok",
      applied_version: settingsResponse.version,
      error: null,
    });
    for (const s of [applying, ok]) {
      expect(s.hardware).toEqual({
        ram_mb: 16384,
        disk_free_mb: 120000,
        cpu_cores: 8,
        gpu_count: 0,
        gpu_memory_mb: 0,
      });
    }
    for (const s of [applying, ok]) expect(s.chat_url).toBe("http://192.168.252.19:30080");
    for (const s of [applying, ok]) expect(s.mode).toBe("chat");
    for (const s of [applying, ok]) expect(s.release_version).toBe(RELEASE_VERSION);
    expect(ok.selfcheck).toMatchObject({ failed: 0, lockdown_enabled: true });
    expect(ok.selfcheck.checks.every((c: { result: string }) => c.result === "pass")).toBe(true);
  });

  it("asks for the applied version on the next poll", async () => {
    const { agent } = make();
    await agent.enroll();
    settingsAnswers = [{ status: 200, body: settingsResponse }];
    await agent.poll();
    calls = [];
    await agent.poll();
    expect(calls.map((c) => c.path)).toContain(
      `/api/agent/settings?known_version=${settingsResponse.version}`,
    );
  });

  it("remembers the applied version across restarts", async () => {
    await make().agent.enroll();
    settingsAnswers = [{ status: 200, body: settingsResponse }];
    await make().agent.poll();
    calls = [];
    await make({ token: undefined }).agent.poll();
    expect(calls.map((c) => c.path).join(" ")).toContain(
      `known_version=${settingsResponse.version}`,
    );
  });

  it("refuses settings that break Contract 1 and reports an error", async () => {
    const { agent } = make();
    await agent.enroll();
    calls = [];
    settingsAnswers = [
      { status: 200, body: readJsonFixture("api/invalid-settings-response-version-zero.json") },
    ];
    await agent.poll();
    const reports = statuses();
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({ state: "error", error: { code: "invalid_settings" } });
    expect(statusRequestSchema.safeParse(reports[0]).success).toBe(true);
  });

  it("reports revoked when a status report gets a 401", async () => {
    const { agent } = make();
    await agent.enroll();
    server.removeAllListeners("request");
    server.on("request", (req, res) => {
      res.statusCode = req.url!.includes("/status") ? 401 : 200;
      res.setHeader("content-type", "application/json");
      res.end(req.url!.includes("/status") ? undefined : JSON.stringify(settingsResponse));
    });
    expect(await agent.poll()).toBe("revoked");
  });

  it("reports revoked on 401 and stops", async () => {
    const { agent, lines } = make();
    await agent.enroll();
    settingsAnswers = [{ status: 401 }];
    expect(await agent.poll()).toBe("revoked");
    expect(lines.join("\n")).toMatch(/revoked/);
  });
});

describe("flags", () => {
  it("--fail reports model_download_failed and keeps the old applied version", async () => {
    const { agent } = make({ fail: true });
    await agent.enroll();
    calls = [];
    settingsAnswers = [{ status: 200, body: settingsResponse }];
    await agent.poll();
    const error = statuses()[1];
    expect(statusRequestSchema.safeParse(error).success).toBe(true);
    expect(error).toMatchObject({
      state: "error",
      applied_version: null,
      error: { code: "model_download_failed" },
    });
    expect(error.error!.message.length).toBeLessThanOrEqual(200);
    calls = [];
    settingsAnswers = [{ status: 200, body: settingsResponse }];
    expect(await agent.poll()).toBe("idle");
    expect(calls.map((c) => c.path)).toEqual([
      "/api/agent/release",
      "/api/agent/settings?known_version=0",
    ]);
    expect(statuses()).toEqual([]);
  });

  it("--lockdown-off reports lockdown_enabled false and one failed check", async () => {
    const { agent } = make({ lockdownOff: true });
    await agent.enroll();
    calls = [];
    settingsAnswers = [{ status: 200, body: settingsResponse }];
    await agent.poll();
    const ok = statuses()[1];
    expect(statusRequestSchema.safeParse(ok).success).toBe(true);
    expect(ok.selfcheck.lockdown_enabled).toBe(false);
    expect(ok.selfcheck.failed).toBe(1);
    expect(ok.selfcheck.checks.filter((c: { result: string }) => c.result === "fail")).toHaveLength(
      1,
    );
  });
});

describe("parseArgs", () => {
  it("reads the flags with defaults", () => {
    expect(parseArgs(["--url", "http://x", "--token", "enr_a"])).toMatchObject({
      url: "http://x",
      token: "enr_a",
      interval: 10,
      fail: false,
      lockdownOff: false,
    });
    expect(
      parseArgs(["--url", "http://x", "--interval", "2", "--fail", "--lockdown-off"]),
    ).toMatchObject({ interval: 2, fail: true, lockdownOff: true });
  });

  it("requires --url and rejects unknown flags", () => {
    expect(() => parseArgs([])).toThrow(/--url/);
    expect(() => parseArgs(["--url", "http://x", "--nope"])).toThrow(/--nope/);
  });
});
