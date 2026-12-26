import "server-only";

const REDACTED = "[redacted]";
const MAX_DEPTH = 20;

// Things that look like a secret wherever they appear inside a string. No word boundary on the
// prefixed ones: `_` counts as a word character, so `\b` would let `my_agk_...` or `agent_key=agk_...`
// through. Over-redacting a lookalike is fine; leaking a key is not.
const SECRET_PATTERNS: RegExp[] = [
  /(?:enr|agk|mcl)_[A-Za-z0-9_-]{8,}/g, // our enrollment tokens, agent keys and connect links
  /sb_(?:secret|publishable)_[A-Za-z0-9_-]+/g, // Supabase API keys
  /eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*/g, // JWTs (the service-role key)
  /(?<![0-9a-f])[0-9a-f]{64}(?![0-9a-f])/gi, // SHA-256 hashes of tokens (and not longer hex)
];
const BEARER = /\bBearer\s+[^\s,;"']+/gi;

// Object keys whose value is never worth logging, whatever it looks like. Tested against the key
// in snake_case, so agentKey and agent_key are the same field.
const SENSITIVE_KEY =
  /^(?:authorization|cookie|set-cookie|password|passwd|secret|token|key|api[-_]?key)$|(?:_|-)(?:token|key|secret|hash|password)$|^(?:token|key|secret|password)(?:_|-)/;

function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY.test(key.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase());
}

function redactString(value: string): string {
  let out = value.replace(BEARER, `Bearer ${REDACTED}`);
  for (const pattern of SECRET_PATTERNS) out = out.replace(pattern, REDACTED);
  return out;
}

function walk(value: unknown, depth: number, seen: WeakSet<object>): unknown {
  if (typeof value === "string") return redactString(value);
  // JSON cannot carry these, and a log or database insert would throw or silently drop them.
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "function") return "[function]";
  if (typeof value === "symbol") return "[symbol]";
  if (value === null || typeof value !== "object") return value;
  // Deeper than any log line should be, or a cycle (`seen` holds the path being walked): drop it rather than risk leaking or looping.
  if (depth >= MAX_DEPTH || seen.has(value)) return REDACTED;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? REDACTED : value.toISOString();
  // Bytes can hold anything (a key, a body): never expand them into the log.
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return "[binary]";
  if (value instanceof Error) {
    const out: Record<string, unknown> = { name: value.name, message: redactString(value.message) };
    if (value.cause !== undefined) out.cause = walk(value.cause, depth + 1, seen);
    return out;
  }
  seen.add(value);

  if (value instanceof Map || value instanceof Set) {
    const entries = value instanceof Map ? Object.fromEntries(value) : Array.from(value);
    const out = walk(entries, depth + 1, seen);
    seen.delete(value);
    return out;
  }

  if (Array.isArray(value)) {
    const items = value.map((item) => walk(item, depth + 1, seen));
    seen.delete(value);
    return items;
  }

  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    out[redactString(key)] = isSensitiveKey(key) ? REDACTED : walk(item, depth + 1, seen);
  }
  seen.delete(value);
  return out;
}

/**
 * A copy of `value` that is safe to log: anything that looks like a token, key or hash is replaced
 * with "[redacted]", and so is the value of any field named like a secret. Never changes its input.
 * Run everything that may carry request data through this before it reaches a log.
 */
export function redact(value: unknown): unknown {
  return walk(value, 0, new WeakSet());
}
