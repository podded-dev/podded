import type { StoredSettings } from "./stored";

/**
 * Whether two settings are the same to the database: equal values, where the order of the keys of an
 * object does not matter and the order of a list does (the same comparison as the jsonb equality in
 * save_settings_version). Order counts because a reordered list is still a change that gets saved.
 */
export function isSameSettings(a: StoredSettings, b: StoredSettings): boolean {
  return isSameValue(a, b);
}

function isSameValue(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, i) => isSameValue(item, b[i]))
    );
  }
  if (typeof a === "object" && typeof b === "object" && a !== null && b !== null) {
    const keys = Object.keys(a);
    return (
      keys.length === Object.keys(b).length &&
      keys.every(
        (key) =>
          Object.hasOwn(b, key) &&
          isSameValue((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]),
      )
    );
  }
  return a === b;
}
