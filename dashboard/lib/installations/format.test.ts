import { describe, expect, it } from "vitest";

import { formatDateTime, formatExpiry, formatLastSeen, formatMode } from "./format";

const NOW = new Date("2026-11-05T12:00:00.000Z");
const ago = (seconds: number) => new Date(NOW.getTime() - seconds * 1000).toISOString();

describe("formatLastSeen", () => {
  it.each([
    ["never seen", null, "Never"],
    ["unreadable", "garbage", "Never"],
    ["a few seconds ago", ago(20), "Just now"],
    ["59 seconds ago", ago(59), "Just now"],
    ["a minute ago", ago(60), "1 min ago"],
    ["5 minutes ago", ago(5 * 60 + 30), "5 min ago"],
    ["59 minutes ago", ago(59 * 60 + 59), "59 min ago"],
    ["an hour ago", ago(3600), "1 h ago"],
    ["23 hours ago", ago(23 * 3600 + 59), "23 h ago"],
    ["a day ago", ago(24 * 3600), "1 d ago"],
    ["40 days ago", ago(40 * 24 * 3600), "40 d ago"],
    ["a little in the future (clock skew)", ago(-30), "Just now"],
  ])("%s", (_name, lastSeen, expected) => {
    expect(formatLastSeen(lastSeen, NOW)).toBe(expected);
  });

  it("accepts a Date", () => {
    expect(formatLastSeen(new Date(NOW.getTime() - 120_000), NOW)).toBe("2 min ago");
  });
});

describe("formatDateTime", () => {
  it("writes when something happened the same way as an expiry", () => {
    const iso = "2026-12-17T09:05:00.000Z";
    expect(formatDateTime(iso)).toBe(formatExpiry(iso));
    expect(formatDateTime(iso)).toMatch(/2026/);
    expect(formatDateTime("not a date")).toBe("an unknown time");
  });
});

describe("formatExpiry", () => {
  it("writes the date and the time in the reader's own language and time zone", () => {
    const iso = "2026-11-06T22:30:00.000Z";
    const expected = new Date(iso).toLocaleString(undefined, {
      dateStyle: "medium",
      timeStyle: "short",
    });
    expect(formatExpiry(iso)).toBe(expected);
    expect(formatExpiry(iso)).toMatch(/2026/);
  });

  it("does not make up a date for a value it cannot read", () => {
    expect(formatExpiry("garbage")).toBe("an unknown time");
  });
});

describe("formatMode", () => {
  it("names the mode an agent reported", () => {
    expect(formatMode("chat")).toBe("Chat");
    expect(formatMode("workspaces")).toBe("Workspaces");
  });

  it("says chat for an agent that never reported one, which only runs chat", () => {
    expect(formatMode(null)).toBe("Chat (not reported by the agent yet)");
  });
});

describe("formatUtcDateTime", () => {
  it("gives the same text to the server and to every browser: UTC, day first", async () => {
    const { formatUtcDateTime } = await import("./format");
    expect(formatUtcDateTime("2026-12-24T10:00:00+00:00")).toBe("24 Dec 2026, 10:00 UTC");
    expect(formatUtcDateTime("2026-12-24T01:30:00+02:00")).toBe("23 Dec 2026, 23:30 UTC");
    expect(formatUtcDateTime("nonsense")).toBe("an unknown time");
  });
});
