import { describe, expect, it } from "vitest";

import { securityHeaders } from "./next.config";

function headerMap(supabaseUrl: string | undefined) {
  return new Map(securityHeaders(supabaseUrl).map((h) => [h.key, h.value]));
}

describe("securityHeaders", () => {
  const headers = headerMap("https://abc.supabase.co");

  it("sets the five required protections", () => {
    expect(headers.get("Strict-Transport-Security")).toMatch(/max-age=\d{8,}/);
    expect(headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(headers.get("Referrer-Policy")).toBe("strict-origin-when-cross-origin");
    expect(headers.get("X-Frame-Options")).toBe("DENY");
    expect(headers.get("Content-Security-Policy")).toContain("frame-ancestors 'none'");
  });

  it("limits the page to itself plus its own Supabase project", () => {
    const csp = headers.get("Content-Security-Policy")!;
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("connect-src 'self' https://abc.supabase.co wss://abc.supabase.co");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("base-uri 'self'");
    expect(csp).toContain("form-action 'self'");
    expect(csp).not.toMatch(/unsafe-eval|\*/);
  });

  it("lets forms redirect to the landing page, and only to it", () => {
    const csp = securityHeaders("https://abc.supabase.co", "https://podded.dev/some/path").find(
      (h) => h.key === "Content-Security-Policy",
    )!.value;
    expect(csp).toContain("form-action 'self' https://podded.dev;");
  });

  it("falls back to 'self' when the Supabase URL is missing or invalid", () => {
    for (const value of [undefined, "not a url"]) {
      expect(headerMap(value).get("Content-Security-Policy")).toContain("connect-src 'self';");
    }
  });
});
