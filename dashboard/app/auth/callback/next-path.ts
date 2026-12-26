// Only plain same-site paths such as "/reset-password": letters, digits, dashes, underscores and
// slashes. No query, no scheme, no "//" or backslash tricks, so an emailed link can never send a
// visitor to another site.
const SAFE_PATH = /^\/(?:[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*)?$/;

export function safeNextPath(next: string | null | undefined): string {
  return next && SAFE_PATH.test(next) ? next : "/";
}
