import type { NextConfig } from "next";

/**
 * Headers for every response. The policy is static, so it needs `'unsafe-inline'` for the inline
 * scripts and styles Next.js emits (a nonce would need per-request rendering). The browser only
 * talks to this site and to our Supabase project, read at build time from NEXT_PUBLIC_SUPABASE_URL.
 * `form-action` also covers the redirect that follows a form POST, so the landing page (where log out
 * sends the visitor, NEXT_PUBLIC_LANDING_URL) must be allowed there or the browser blocks the redirect.
 */
export function securityHeaders(supabaseUrl: string | undefined, landingUrl?: string) {
  const connect = ["'self'"];
  try {
    if (supabaseUrl) {
      const url = new URL(supabaseUrl);
      connect.push(url.origin, `${url.protocol === "https:" ? "wss" : "ws"}://${url.host}`);
    }
  } catch {
    // An invalid URL is reported at startup by the environment check; keep the policy strict.
  }

  const formAction = ["'self'"];
  try {
    if (landingUrl) formAction.push(new URL(landingUrl).origin);
  } catch {
    // An invalid URL is reported at startup by the environment check; keep the policy strict.
  }

  const csp = [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    `connect-src ${connect.join(" ")}`,
    "object-src 'none'",
    "base-uri 'self'",
    `form-action ${formAction.join(" ")}`,
    "frame-ancestors 'none'",
  ].join("; ");

  return [
    { key: "Content-Security-Policy", value: csp },
    { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    { key: "X-Frame-Options", value: "DENY" },
  ];
}

const nextConfig: NextConfig = {
  output: "standalone",
  cacheComponents: true,
  partialPrefetching: true,
  async headers() {
    return [
      {
        source: "/:path*",
        headers: securityHeaders(
          process.env.NEXT_PUBLIC_SUPABASE_URL,
          process.env.NEXT_PUBLIC_LANDING_URL,
        ),
      },
    ];
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
