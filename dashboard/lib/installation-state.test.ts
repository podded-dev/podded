import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  OFFLINE_AFTER_SECONDS,
  POLL_INTERVAL_SECONDS,
  STORED_INSTALLATION_STATES,
  getDisplayState,
  type DisplayState,
  type StoredInstallationState,
} from "./installation-state";

const NOW = new Date("2026-11-05T12:00:00.000Z");

/** The ISO time `milliseconds` before NOW, the way the database returns it. */
const ago = (milliseconds: number) => new Date(NOW.getTime() - milliseconds).toISOString();
const seconds = (n: number) => n * 1000;

describe("constants", () => {
  it("agents poll every 60 seconds, and offline means three missed polls", () => {
    expect(POLL_INTERVAL_SECONDS).toBe(60);
    expect(OFFLINE_AFTER_SECONDS).toBe(3 * POLL_INTERVAL_SECONDS);
    expect(OFFLINE_AFTER_SECONDS).toBe(180);
  });
});

describe("getDisplayState", () => {
  const cases: [string, StoredInstallationState, string | null, DisplayState][] = [
    // never enrolled: nothing else matters
    ["never enrolled, never seen", "pending", null, "pending"],
    ["never enrolled, even if a time is set", "pending", ago(seconds(5)), "pending"],
    ["never enrolled, even if that time is old", "pending", ago(seconds(3600)), "pending"],

    // the agent's reported states, while it keeps reporting
    ["connected and seen just now", "connected", ago(0), "connected"],
    ["ok maps to connected", "ok", ago(seconds(10)), "connected"],
    ["applying", "applying", ago(seconds(30)), "applying"],
    ["error", "error", ago(seconds(30)), "error"],

    // the boundary: offline is strictly OLDER than 3 x 60 seconds
    ["seen 179 s ago is still connected", "connected", ago(seconds(179)), "connected"],
    ["seen exactly 180 s ago is still connected", "connected", ago(seconds(180)), "connected"],
    ["seen 180.001 s ago is offline", "connected", ago(seconds(180) + 1), "offline"],
    ["seen 181 s ago is offline", "ok", ago(seconds(181)), "offline"],

    // stale news is not news: a silent agent is offline whatever it last said
    ["applying but silent for 200 s", "applying", ago(seconds(200)), "offline"],
    ["error but silent for an hour", "error", ago(seconds(3600)), "offline"],
    ["connected but silent for a day", "connected", ago(seconds(86_400)), "offline"],

    // enrolled but never heard from since
    ["enrolled but never seen", "connected", null, "offline"],
    ["applying but never seen", "applying", null, "offline"],

    // a clock a little ahead of ours is not a reason to call it offline
    ["seen 30 s in the future (clock skew)", "connected", ago(-seconds(30)), "connected"],
  ];

  it.each(cases)("%s", (_name, state, lastSeen, expected) => {
    expect(getDisplayState({ state, last_seen_at: lastSeen }, NOW)).toBe(expected);
  });

  it("accepts a Date as well as an ISO string", () => {
    const seen = new Date(NOW.getTime() - seconds(60));
    expect(getDisplayState({ state: "connected", last_seen_at: seen }, NOW)).toBe("connected");
    const stale = new Date(NOW.getTime() - seconds(600));
    expect(getDisplayState({ state: "connected", last_seen_at: stale }, NOW)).toBe("offline");
  });

  it("treats a time it cannot read as offline rather than guessing", () => {
    expect(getDisplayState({ state: "connected", last_seen_at: "garbage" }, NOW)).toBe("offline");
  });

  it("depends only on its arguments (the same input gives the same answer later)", () => {
    const input = { state: "connected", last_seen_at: ago(seconds(100)) } as const;
    expect(getDisplayState(input, NOW)).toBe("connected");
    expect(getDisplayState(input, new Date(NOW.getTime() + seconds(100)))).toBe("offline");
  });

  it("ignores other columns of the installation row", () => {
    const row = {
      state: "ok" as const,
      last_seen_at: ago(seconds(5)),
      name: "Server 1",
      applied_version: 4,
    };
    expect(getDisplayState(row, NOW)).toBe("connected");
  });
});

describe("STORED_INSTALLATION_STATES", () => {
  it("lists exactly the values the database allows for installations.state", () => {
    // If a migration changes the check constraint, this fails until the list (and the code that
    // reads it) is updated.
    const migration = readFileSync(
      join(__dirname, "..", "supabase", "migrations", "20261104000000_schema.sql"),
      "utf8",
    );
    const table = /create table installations \(([\s\S]*?)\n\);/.exec(migration)?.[1] ?? "";
    const allowed =
      /state text not null[^\n]*check \(state in \(([^)]*)\)\)/.exec(table)?.[1] ?? "";
    const values = [...allowed.matchAll(/'([^']+)'/g)].map((match) => match[1]);
    expect(values.length).toBeGreaterThan(0);
    expect([...STORED_INSTALLATION_STATES].sort()).toEqual([...values].sort());
  });
});
