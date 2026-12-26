import { describe, expect, it } from "vitest";

import { safeNextPath } from "./next-path";

describe("safeNextPath", () => {
  it.each([
    ["/reset-password", "/reset-password"],
    ["/", "/"],
    ["/installations", "/installations"],
    ["/installations/new", "/installations/new"],
  ])("keeps the same-site path %s", (input, expected) => {
    expect(safeNextPath(input)).toBe(expected);
  });

  it.each([
    null,
    undefined,
    "",
    "reset-password",
    "//evil.example",
    "///evil.example",
    "/\\evil.example",
    "https://evil.example",
    "http://localhost:3000/x",
    "javascript:alert(1)",
    "/%2f%2fevil.example",
    "/path?with=query",
    "/path#hash",
    "/with space",
    "/new\nline",
  ])("falls back to / for %j", (input) => {
    expect(safeNextPath(input)).toBe("/");
  });
});
