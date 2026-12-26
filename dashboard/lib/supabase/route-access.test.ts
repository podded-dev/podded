import { describe, expect, it } from "vitest";

import { decideRouteAccess } from "./route-access";

const allow = { action: "allow" };
const toLogin = { action: "redirect", to: "/login" };
const toHome = { action: "redirect", to: "/installations" };

describe("decideRouteAccess", () => {
  describe.each([true, false])("public routes (signed in: %s)", (signedIn) => {
    it.each([
      "/auth/callback",
      "/auth/confirm/extra",
      "/api/agent/enroll",
      "/api/agent/settings",
      "/api/agent/status",
      "/api/health",
      "/api/github/webhook",
      "/api/internal/sweep",
      "/install.sh",
      "/forgot-password",
      // A pod's developer has no account: the connect page and its API are for whoever holds a link.
      "/connect",
      "/api/connect/open",
      "/api/connect/save",
    ])("allows %s", (path) => {
      expect(decideRouteAccess(path, signedIn)).toEqual(allow);
    });
  });

  describe("logged-out visitors", () => {
    it.each([
      "/installations",
      "/installations/new",
      "/installations/0b6ac2f4/settings",
      "/members",
      "/audit",
      "/onboarding",
      "/reset-password",
      "/account",
      "/anything/else/at/all",
    ])("are sent from %s to /login", (path) => {
      expect(decideRouteAccess(path, false)).toEqual(toLogin);
    });

    it("can open /", () => {
      expect(decideRouteAccess("/", false)).toEqual(allow);
    });

    it.each(["/login", "/signup"])("can open %s", (path) => {
      expect(decideRouteAccess(path, false)).toEqual(allow);
    });

    it("cannot reach private routes through look-alike public prefixes", () => {
      for (const path of [
        "/authors",
        "/auth-admin",
        "/api/agents",
        "/api/agent-admin",
        "/connect/anything",
        "/connections",
        "/api/connections",
        "/api/healthcheck",
        "/api/github/setup",
        "/api/github/webhooks",
        "/api/internal/other",
        "/loginx",
        "/Login",
        "/AUTH/x",
      ]) {
        expect(decideRouteAccess(path, false), path).toEqual(toLogin);
      }
    });
  });

  describe("logged-in visitors", () => {
    it.each(["/", "/login", "/signup", "/login/", "/signup/"])("are sent away from %s", (path) => {
      expect(decideRouteAccess(path, true)).toEqual(toHome);
    });

    it.each(["/installations", "/members", "/audit", "/onboarding", "/reset-password"])(
      "can open %s",
      (path) => {
        expect(decideRouteAccess(path, true)).toEqual(allow);
      },
    );
  });

  it("ignores a trailing slash when matching", () => {
    expect(decideRouteAccess("/installations/", false)).toEqual(toLogin);
    expect(decideRouteAccess("/api/health/", false)).toEqual(allow);
  });
});
