import { beforeEach, describe, expect, it, vi } from "vitest";

const latest = vi.fn();
vi.mock("./agent-settings", () => ({ getLatestSettings: (id: string) => latest(id) }));

const providerKey = vi.fn();
vi.mock("./credentials", async () => {
  const actual = await vi.importActual<typeof import("./credentials")>("./credentials");
  return { ...actual, getGatewayProviderKey: (id: string) => providerKey(id) };
});

import { getAgentCredentials } from "./agent-credentials";

const INSTALLATION = "2d8ce4b6-5d9a-4f9e-8f4e-7c3b2a9d1e33";
const GATEWAY = {
  baseUrl: "https://api.together.xyz/v1",
  models: [{ alias: "qwen3-coder", model: "Qwen/Qwen3-Coder-480B-A35B-Instruct" }],
};
const WORKSPACE = {
  roles: [{ alias: "backend", repos: [], tools: ["codex"], egressHosts: [], mounts: [] }],
  pods: [],
};
const CHAT = {
  models: {
    chat: [{ alias: "chat", ollama: "qwen2.5:1.5b" }],
    embedding: { alias: "embed", ollama: "nomic-embed-text" },
  },
  groups: [],
};

beforeEach(() => {
  latest
    .mockReset()
    .mockResolvedValue({ version: 4, settings: { ...WORKSPACE, gateway: GATEWAY } });
  providerKey.mockReset().mockResolvedValue("tok-0123456789abcdef");
});

describe("getAgentCredentials", () => {
  it("hands over the provider key of an installation that has a gateway", async () => {
    await expect(getAgentCredentials(INSTALLATION)).resolves.toEqual({
      gateway_provider_key: "tok-0123456789abcdef",
    });
    expect(providerKey).toHaveBeenCalledWith(INSTALLATION);
  });

  it("hands over nothing when the settings configure no gateway, even with a key stored", async () => {
    latest.mockResolvedValue({ version: 4, settings: WORKSPACE });
    await expect(getAgentCredentials(INSTALLATION)).resolves.toBeNull();
  });

  it("hands over nothing to a chat installation", async () => {
    latest.mockResolvedValue({ version: 4, settings: CHAT });
    await expect(getAgentCredentials(INSTALLATION)).resolves.toBeNull();
  });

  it("hands over nothing before any settings are saved", async () => {
    latest.mockResolvedValue(null);
    await expect(getAgentCredentials(INSTALLATION)).resolves.toBeNull();
  });

  it("is null, not an error, when the gateway has no key yet", async () => {
    providerKey.mockResolvedValue(null);
    await expect(getAgentCredentials(INSTALLATION)).resolves.toBeNull();
  });

  it("throws rather than saying 'no key' when the stored one cannot be opened", async () => {
    providerKey.mockRejectedValue(new Error("the key v1 is not listed"));
    await expect(getAgentCredentials(INSTALLATION)).rejects.toThrow(
      "Could not read the credentials.",
    );
  });

  it("never lets the reason of a failure out of here", async () => {
    providerKey.mockRejectedValue(new Error("while opening tok-0123456789abcdef"));
    await expect(getAgentCredentials(INSTALLATION)).rejects.toSatisfy(
      (error: Error) => !error.message.includes("tok-0123456789abcdef"),
    );
  });
});
