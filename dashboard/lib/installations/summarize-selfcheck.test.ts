import { describe, expect, it } from "vitest";

import { parseSelfcheck } from "./summarize-selfcheck";

const valid = {
  passed: 1,
  failed: 0,
  skipped: 0,
  lockdown_enabled: true,
  checks: [{ name: "chat app -> internet is blocked", result: "pass" }],
};

describe("parseSelfcheck", () => {
  it("accepts a valid self-check", () => expect(parseSelfcheck(valid)).toEqual(valid));
  it("returns null for null, junk and unknown fields", () => {
    expect(parseSelfcheck(null)).toBeNull();
    expect(parseSelfcheck("x")).toBeNull();
    expect(parseSelfcheck({ ...valid, extra: 1 })).toBeNull();
  });
});
