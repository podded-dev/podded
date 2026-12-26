import { beforeEach, describe, expect, it, vi } from "vitest";

type Result = { data: unknown; error: unknown };
const calls: { table?: string; method: string; args: unknown[] }[] = [];
let result: Result = { data: null, error: null };

vi.mock("./admin-client", () => ({
  createAdminClient: () => {
    const chain: Record<string, unknown> = {};
    chain.from = (...args: unknown[]) => (calls.push({ method: "from", args }), chain);
    for (const method of ["select", "eq", "order", "limit"]) {
      chain[method] = (...args: unknown[]) => (calls.push({ method, args }), chain);
    }
    chain.maybeSingle = async () => result;
    return chain;
  },
}));

import { getLatestSettings } from "./agent-settings";

const INSTALLATION = "2d8ce4b6-5d9a-4f9e-8f4e-7c3b2a9d1e33";
const SETTINGS = {
  models: {
    chat: [{ alias: "chat", ollama: "qwen2.5:1.5b" }],
    embedding: { alias: "embed", ollama: "nomic-embed-text" },
  },
  groups: [{ alias: "staff", models: ["chat"] }],
};

const GATEWAY = {
  baseUrl: "https://api.together.xyz/v1",
  models: [{ alias: "qwen3-coder", model: "Qwen/Qwen3-Coder-480B-A35B-Instruct" }],
};
const WORKSPACE = {
  roles: [{ alias: "backend", repos: [], tools: ["codex"], egressHosts: [], mounts: [] }],
  pods: [],
};

beforeEach(() => {
  calls.length = 0;
  result = { data: null, error: null };
});

describe("getLatestSettings", () => {
  it("returns the newest saved version of the installation", async () => {
    result = { data: { version: 4, settings: SETTINGS }, error: null };
    await expect(getLatestSettings(INSTALLATION)).resolves.toEqual({
      version: 4,
      settings: SETTINGS,
    });
  });

  it("asks for the highest version of that one installation only, one row", async () => {
    await getLatestSettings(INSTALLATION);
    expect(calls).toEqual([
      { method: "from", args: ["settings_versions"] },
      { method: "select", args: ["version, settings"] },
      { method: "eq", args: ["installation_id", INSTALLATION] },
      { method: "order", args: ["version", { ascending: false }] },
      { method: "limit", args: [1] },
    ]);
  });

  it("returns null when nothing was saved yet", async () => {
    await expect(getLatestSettings(INSTALLATION)).resolves.toBeNull();
  });

  it("returns roles and pods, the settings of a workspace installation", async () => {
    const roles = {
      roles: [{ alias: "backend", repos: [], tools: [], egressHosts: [], mounts: [] }],
      pods: [],
    };
    result = { data: { version: 4, settings: roles }, error: null };
    await expect(getLatestSettings(INSTALLATION)).resolves.toEqual({ version: 4, settings: roles });
  });

  it("returns the settings of a workspace installation that has a gateway", async () => {
    const settings = { ...WORKSPACE, gateway: GATEWAY };
    result = { data: { version: 4, settings }, error: null };
    await expect(getLatestSettings(INSTALLATION)).resolves.toEqual({ version: 4, settings });
  });

  it("throws when the read fails, so the agent is not told 'nothing saved'", async () => {
    result = { data: null, error: { message: "db down" } };
    await expect(getLatestSettings(INSTALLATION)).rejects.toThrow("Could not read the settings.");
  });

  it.each([
    ["a settings value that breaks the contract", { version: 4, settings: { models: {} } }],
    ["extra fields in the settings", { version: 4, settings: { ...SETTINGS, secret: "x" } }],
    ["a version that is not a number", { version: "4", settings: SETTINGS }],
    ["a version below 1", { version: 0, settings: SETTINGS }],
  ])("throws on %s instead of sending it to a machine", async (_name, data) => {
    result = { data, error: null };
    await expect(getLatestSettings(INSTALLATION)).rejects.toThrow("Could not read the settings.");
  });
});
