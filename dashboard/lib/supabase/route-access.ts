// Who may open which URL. Pure and framework-free so it can be tested without a request.
//
// Default deny: route groups such as `(app)` do not appear in URLs, so instead of listing the
// private routes we list the public ones and treat everything else as private.

export const LOGIN_PATH = "/login";
/** Where a logged-in visitor lands after logging in, or when they open / or a guest-only page such as /login. */
export const SIGNED_IN_HOME_PATH = "/installations";

/** Exact public paths. */
const PUBLIC_PATHS = new Set([
  "/",
  "/login",
  "/signup",
  "/forgot-password",
  "/api/health",
  // Machine-facing, each with its own check: GitHub's signature, the sweep's secret.
  "/api/github/webhook",
  "/api/internal/sweep",
  "/install.sh",
  // The page a connect link opens (#347, ADR 20): a pod's developer has no account. The link's token
  // is all it goes by, and it is in the address's fragment, which no server sees.
  "/connect",
]);
/** Public path trees: the prefix itself and everything below it. */
const PUBLIC_PREFIXES = ["/auth", "/api/agent", "/api/connect"];
/** Pages only for visitors who are not logged in. */
const GUEST_ONLY_PATHS = new Set(["/login", "/signup"]);

export type RouteDecision = { action: "allow" } | { action: "redirect"; to: string };

function normalize(pathname: string): string {
  return pathname.length > 1 && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
}

function isPublic(path: string): boolean {
  return (
    PUBLIC_PATHS.has(path) ||
    PUBLIC_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`))
  );
}

export function decideRouteAccess(pathname: string, signedIn: boolean): RouteDecision {
  const path = normalize(pathname);

  if (signedIn && (path === "/" || GUEST_ONLY_PATHS.has(path))) {
    return { action: "redirect", to: SIGNED_IN_HOME_PATH };
  }
  if (isPublic(path) || signedIn) {
    return { action: "allow" };
  }
  return { action: "redirect", to: LOGIN_PATH };
}
