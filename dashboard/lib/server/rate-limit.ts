import "server-only";

export const DEFAULT_LIMIT = 60;
export const DEFAULT_WINDOW_MS = 60_000;
const DEFAULT_MAX_KEYS = 10_000;

export type RateLimitResult = {
  allowed: boolean;
  /** Requests left in the current window. */
  remaining: number;
  /** When refused: whole seconds until a request is allowed again (at least 1). */
  retryAfterSeconds: number;
};

/**
 * What the API routes need from a rate limiter. Keep it this small so a shared store (Redis) can
 * replace the in-memory version later without touching the callers. `check` counts the request.
 */
export interface RateLimiter {
  check(key: string): RateLimitResult;
}

/**
 * Fixed-window limiter that keeps its counts in this process's memory.
 *
 * It only works for a single instance: with several containers each one counts on its own, so the
 * real limit is the limit times the number of instances, and a restart resets every count. That is
 * acceptable for V1 (one container, see the deployment guide); use a shared store beyond that.
 */
export function createMemoryRateLimiter({
  limit = DEFAULT_LIMIT,
  windowMs = DEFAULT_WINDOW_MS,
  maxKeys = DEFAULT_MAX_KEYS,
  now = Date.now,
}: {
  limit?: number;
  windowMs?: number;
  maxKeys?: number;
  now?: () => number;
} = {}): RateLimiter & {
  size(): number;
} {
  const windows = new Map<string, { start: number; count: number }>();
  let lastSweep = now();

  function dropFinishedWindows(at: number) {
    lastSweep = at;
    for (const [key, entry] of windows) {
      if (at - entry.start >= windowMs) windows.delete(key);
    }
  }

  return {
    check(key) {
      const at = now();
      // Once per window, forget the windows that are over so idle keys do not pile up.
      if (at - lastSweep >= windowMs) dropFinishedWindows(at);

      let entry = windows.get(key);
      if (entry && at - entry.start >= windowMs) {
        windows.delete(key);
        entry = undefined;
      }
      if (!entry) {
        if (windows.size >= maxKeys) dropFinishedWindows(at);
        if (windows.size >= maxKeys) {
          // Full of live windows: a flood of distinct keys. Forgetting one to make room would let
          // the flood reset the count of a key that is being limited, so a new key goes uncounted
          // instead. Every key already counted keeps its limit.
          return { allowed: true, remaining: limit - 1, retryAfterSeconds: 0 };
        }
        entry = { start: at, count: 0 };
        windows.set(key, entry);
      }

      if (entry.count >= limit) {
        const retryAfterSeconds = Math.max(1, Math.ceil((entry.start + windowMs - at) / 1000));
        return { allowed: false, remaining: 0, retryAfterSeconds };
      }
      entry.count += 1;
      return { allowed: true, remaining: limit - entry.count, retryAfterSeconds: 0 };
    },
    size: () => windows.size,
  };
}
