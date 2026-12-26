import { describe, expect, it } from "vitest";

import { config } from "./proxy";

// The matcher decides which requests reach the proxy at all, so a mistake here is a hole or a
// broken page. Next.js uses path-to-regexp, but this pattern is also a plain regular expression.
const matcher = new RegExp(`^${config.matcher[0]}$`);

describe("proxy matcher", () => {
  it.each([
    "/_next/static/chunks/app.js",
    "/_next/image",
    "/favicon.ico",
    "/logo.png",
    "/api/agent",
    "/api/agent/enroll",
    "/api/agent/settings",
    "/api/health",
    "/api/github/webhook",
    "/api/internal/sweep",
    "/install.sh",
    "/api/connect/open",
    "/api/connect/save",
  ])("skips %s", (path) => {
    expect(matcher.test(path)).toBe(false);
  });

  it.each([
    "/",
    "/login",
    "/installations",
    "/members",
    "/api/agentfoo",
    "/api/agents",
    "/api/healthcheck",
    "/install.sh/extra",
    "/api/other",
    "/api/connections",
    "/connect",
    "/api/github/setup",
    "/api/github/webhooks",
  ])("runs for %s", (path) => {
    expect(matcher.test(path)).toBe(true);
  });
});
