import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const connection = vi.fn();
vi.mock("next/server", () => ({ connection: () => connection() }));

import { GET } from "./route";

const SHA = "0123456789abcdef".repeat(4);

describe("GET /install.sh", () => {
  beforeEach(() => {
    connection.mockReset();
    vi.stubEnv("PRIVATE_AI_RELEASE_VERSION", "1.2.3");
    vi.stubEnv("PRIVATE_AI_RELEASE_SHA256", SHA);
    vi.stubEnv("PRIVATE_AI_RELEASE_BASE_URL", "https://releases.example.com/private-ai");
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://dashboard.example.com");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("serves the script as plain text, not cached", async () => {
    const response = await GET();
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toMatch(/^text\/plain/);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const text = await response.text();
    expect(text.startsWith("#!/usr/bin/env bash")).toBe(true);
    expect(text).toContain("local dashboard_url='https://dashboard.example.com'");
  });

  it("opts out of prerendering, and reads the environment at request time", async () => {
    await GET();
    expect(connection).toHaveBeenCalledTimes(1);
    // A value changed after the module loaded is the one served.
    vi.stubEnv("PRIVATE_AI_RELEASE_VERSION", "2.0.0");
    expect(await (await GET()).text()).toContain("local version='2.0.0'");
  });

  it("ignores the request: headers and query string never change the output", async () => {
    const plain = await (await GET()).text();
    const call = GET as unknown as (request: Request) => Promise<Response>;
    const hostile = new Request(
      "https://evil.example/install.sh?version=9.9.9&url=https://evil.example",
      {
        headers: { Host: "evil.example", "X-Forwarded-Host": "evil.example", Cookie: "a=b" },
      },
    );
    expect(await (await call(hostile)).text()).toBe(plain);
    expect(plain).not.toContain("evil.example");
  });

  it("answers 503 with a short message when the configuration is missing", async () => {
    vi.stubEnv("PRIVATE_AI_RELEASE_SHA256", "");
    const response = await GET();
    expect(response.status).toBe(503);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const text = await response.text();
    expect(text).not.toMatch(/SHA256|PRIVATE_AI|releases\.example/);
  });

  it.each(["https://x.example/'; id; '", "https://x.example/$(id)", "https://x.example/ a"])(
    "answers 503 for a malicious value %j",
    async (value) => {
      vi.stubEnv("PRIVATE_AI_RELEASE_BASE_URL", value);
      expect((await GET()).status).toBe(503);
    },
  );
});
