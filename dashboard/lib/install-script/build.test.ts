import { describe, expect, it } from "vitest";

import {
  buildInstallScript,
  readInstallScriptConfig,
  readReleaseBaseUrl,
  releasePackageUrl,
} from "./build";

const SHA = "0123456789abcdef".repeat(4);
const ENV = {
  PRIVATE_AI_RELEASE_VERSION: "1.2.3",
  PRIVATE_AI_RELEASE_SHA256: SHA,
  PRIVATE_AI_RELEASE_BASE_URL: "https://releases.example.com/private-ai",
  NEXT_PUBLIC_SITE_URL: "https://dashboard.example.com",
};
const CONFIG = {
  version: "1.2.3",
  sha256: SHA,
  baseUrl: "https://releases.example.com/private-ai",
  dashboardUrl: "https://dashboard.example.com",
};

describe("readInstallScriptConfig", () => {
  it("reads a valid configuration", () => {
    expect(readInstallScriptConfig(ENV)).toEqual(CONFIG);
  });

  it("drops a trailing slash from the addresses", () => {
    const config = readInstallScriptConfig({
      ...ENV,
      PRIVATE_AI_RELEASE_BASE_URL: "https://releases.example.com/x/",
      NEXT_PUBLIC_SITE_URL: "https://dashboard.example.com/",
    });
    expect(config?.baseUrl).toBe("https://releases.example.com/x");
    expect(config?.dashboardUrl).toBe("https://dashboard.example.com");
  });

  it.each(["1.2.3", "10.0.1", "1.2.3-rc.1"])("accepts the version %s", (version) => {
    expect(readInstallScriptConfig({ ...ENV, PRIVATE_AI_RELEASE_VERSION: version })).not.toBeNull();
  });

  it.each([
    "PRIVATE_AI_RELEASE_VERSION",
    "PRIVATE_AI_RELEASE_SHA256",
    "PRIVATE_AI_RELEASE_BASE_URL",
    "NEXT_PUBLIC_SITE_URL",
  ])("is null when %s is missing", (name) => {
    expect(readInstallScriptConfig({ ...ENV, [name]: undefined })).toBeNull();
    expect(readInstallScriptConfig({ ...ENV, [name]: "" })).toBeNull();
  });

  const bad: Record<string, string[]> = {
    PRIVATE_AI_RELEASE_VERSION: ["1.2", "v1.2.3", "1.2.3; rm -rf /", "1.2.3\n", "1.2.3'", "$(id)"],
    PRIVATE_AI_RELEASE_SHA256: [
      SHA.toUpperCase(),
      SHA.slice(1),
      SHA + "0",
      `${SHA.slice(2)}'x`,
      "g".repeat(64),
    ],
    PRIVATE_AI_RELEASE_BASE_URL: [
      "http://releases.example.com",
      "https://rel ease.example.com",
      "https://releases.example.com/'; id; '",
      'https://releases.example.com/"',
      "https://releases.example.com/$(id)",
      "https://releases.example.com/`id`",
      "https://releases.example.com/a\nb",
      "https://user:pw@releases.example.com",
      "https://releases.example.com?x=1",
    ],
    NEXT_PUBLIC_SITE_URL: [
      "http://dashboard.example.com",
      "https://d.example.com/ x",
      "https://d.example.com/$(id)",
    ],
  };
  for (const [name, values] of Object.entries(bad)) {
    it.each(values)(`rejects ${name} = %j`, (value) => {
      expect(readInstallScriptConfig({ ...ENV, [name]: value })).toBeNull();
    });
  }
});

describe("buildInstallScript", () => {
  const script = buildInstallScript(CONFIG);

  it("fills in the four values and leaves no placeholder", () => {
    expect(script).toContain("local version='1.2.3'");
    expect(script).toContain(`local sha256='${SHA}'`);
    expect(script).toContain("local base_url='https://releases.example.com/private-ai'");
    expect(script).toContain("local dashboard_url='https://dashboard.example.com'");
    expect(script).not.toMatch(/@(VERSION|SHA256|BASE_URL|DASHBOARD_URL)@/);
    expect(script).not.toContain("§");
  });

  it("calls the function on the very last line", () => {
    expect(script.trimEnd().split("\n").at(-1)).toBe('private_ai_bootstrap "$@"');
  });

  it("never turns on tracing", () => {
    expect(script).not.toMatch(/set -[a-z]*x|set -o xtrace/);
  });

  it("matches the golden output", () => {
    expect(script).toMatchSnapshot();
  });
});

describe("releasePackageUrl", () => {
  it("builds the address the Release workflow publishes to", () => {
    expect(releasePackageUrl("https://releases.example.com/private-ai", "0.6.0")).toBe(
      "https://releases.example.com/private-ai/v0.6.0/private-ai-0.6.0.tar.gz",
    );
  });

  it("is the same address the bootstrap script fetches", () => {
    const script = buildInstallScript(readInstallScriptConfig(ENV)!);
    // The script builds it from shell variables; expand them the way bash would.
    const fromScript = script
      .match(/"(\$base_url\/v\$version\/private-ai-\$version\.tar\.gz)"/)![1]
      .replace("$base_url", ENV.PRIVATE_AI_RELEASE_BASE_URL)
      .replaceAll("$version", ENV.PRIVATE_AI_RELEASE_VERSION);
    expect(fromScript).toBe(
      releasePackageUrl(ENV.PRIVATE_AI_RELEASE_BASE_URL, ENV.PRIVATE_AI_RELEASE_VERSION),
    );
  });

  it("drops a trailing slash on the base address", () => {
    expect(releasePackageUrl("https://releases.example.com/x/", "1.0.0")).toBe(
      "https://releases.example.com/x/v1.0.0/private-ai-1.0.0.tar.gz",
    );
  });
});

describe("readReleaseBaseUrl", () => {
  it("returns the address without its trailing slashes", () => {
    expect(readReleaseBaseUrl({ PRIVATE_AI_RELEASE_BASE_URL: "https://x.example/r//" })).toBe(
      "https://x.example/r",
    );
  });

  it.each([undefined, "", "http://x.example", "https://x.example/$(id)", "https://x.example/ a"])(
    "returns null for %j",
    (value) => {
      expect(readReleaseBaseUrl({ PRIVATE_AI_RELEASE_BASE_URL: value })).toBeNull();
    },
  );
});
