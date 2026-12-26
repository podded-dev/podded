import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Result = { data: unknown; error: unknown };
const calls: { method: string; args: unknown[] }[] = [];
let result: Result = { data: null, error: null };

vi.mock("./admin-client", () => ({
  createAdminClient: () => {
    const chain: Record<string, unknown> = {};
    chain.from = (...args: unknown[]) => (calls.push({ method: "from", args }), chain);
    for (const method of ["select", "eq"]) {
      chain[method] = (...args: unknown[]) => (calls.push({ method, args }), chain);
    }
    chain.maybeSingle = async () => result;
    return chain;
  },
}));

import { getTargetRelease } from "./agent-release";

const INSTALLATION = "2d8ce4b6-5d9a-4f9e-8f4e-7c3b2a9d1e33";
const SHA = "0123456789abcdef".repeat(4);

beforeEach(() => {
  calls.length = 0;
  result = { data: null, error: null };
  vi.stubEnv("PRIVATE_AI_RELEASE_BASE_URL", "https://releases.example.com/private-ai");
});
afterEach(() => vi.unstubAllEnvs());

describe("getTargetRelease", () => {
  it("returns the chosen release, its checksum and where to fetch it", async () => {
    result = {
      data: { target_release_version: "0.6.0", target_release_sha256: SHA },
      error: null,
    };
    await expect(getTargetRelease(INSTALLATION)).resolves.toEqual({
      version: "0.6.0",
      sha256: SHA,
      url: "https://releases.example.com/private-ai/v0.6.0/private-ai-0.6.0.tar.gz",
    });
  });

  it("reads that one installation's own target only", async () => {
    await getTargetRelease(INSTALLATION);
    expect(calls).toEqual([
      { method: "from", args: ["installations"] },
      { method: "select", args: ["target_release_version, target_release_sha256"] },
      { method: "eq", args: ["id", INSTALLATION] },
    ]);
  });

  it("returns null when no release was chosen for the installation", async () => {
    result = {
      data: { target_release_version: null, target_release_sha256: null },
      error: null,
    };
    await expect(getTargetRelease(INSTALLATION)).resolves.toBeNull();
  });

  it("returns null when the installation is gone", async () => {
    await expect(getTargetRelease(INSTALLATION)).resolves.toBeNull();
  });

  it("throws rather than send a stored value that is not a release", async () => {
    result = {
      data: { target_release_version: "0.6.0; id", target_release_sha256: SHA },
      error: null,
    };
    await expect(getTargetRelease(INSTALLATION)).rejects.toThrow();
  });

  it("throws rather than send a release with no checksum to verify it against", async () => {
    result = {
      data: { target_release_version: "0.6.0", target_release_sha256: null },
      error: null,
    };
    await expect(getTargetRelease(INSTALLATION)).rejects.toThrow();
  });

  it("throws when the dashboard has no address to download releases from", async () => {
    result = {
      data: { target_release_version: "0.6.0", target_release_sha256: SHA },
      error: null,
    };
    vi.stubEnv("PRIVATE_AI_RELEASE_BASE_URL", "");
    await expect(getTargetRelease(INSTALLATION)).rejects.toThrow();
  });

  it("throws when the database could not be read", async () => {
    result = { data: null, error: { message: "boom" } };
    await expect(getTargetRelease(INSTALLATION)).rejects.toThrow();
  });
});
