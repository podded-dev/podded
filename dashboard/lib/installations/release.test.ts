import { describe, expect, it } from "vitest";

import type { Release } from "@/lib/releases";

import { installationRelease } from "./release";

const CATALOG: Release[] = [
  { version: "0.7.0", notes: ["seven"] },
  { version: "0.6.0", notes: ["six"] },
  { version: "0.5.0", notes: ["five"] },
];

const view = (overrides: Parameters<typeof installationRelease>[0]) =>
  installationRelease({ catalog: CATALOG, ...overrides });

const AT = "2026-11-18T10:00:00.000Z";

describe("installationRelease", () => {
  it("says the machine is behind, and what updating would bring", () => {
    expect(view({ running: "0.5.0", offered: "0.7.0", target: null, targetAt: null })).toEqual({
      running: "0.5.0",
      offered: "0.7.0",
      behind: true,
      changes: [
        { version: "0.7.0", notes: ["seven"] },
        { version: "0.6.0", notes: ["six"] },
      ],
      pending: null,
    });
  });

  it("says nothing to do when the machine already runs what is offered", () => {
    const result = view({ running: "0.7.0", offered: "0.7.0", target: null, targetAt: null });
    expect(result.behind).toBe(false);
    expect(result.changes).toEqual([]);
  });

  it("says nothing to do when the machine runs something newer", () => {
    expect(view({ running: "0.7.0", offered: "0.6.0", target: null, targetAt: null }).behind).toBe(
      false,
    );
  });

  it("leaves the machine alone when the dashboard offers no release", () => {
    expect(view({ running: "0.5.0", offered: null, target: null, targetAt: null })).toEqual({
      running: "0.5.0",
      offered: null,
      behind: false,
      changes: [],
      pending: null,
    });
  });

  it("treats a machine that has reported no release as behind: it may be anything", () => {
    const result = view({ running: null, offered: "0.7.0", target: null, targetAt: null });
    expect(result.behind).toBe(true);
    expect(result.changes).toEqual([{ version: "0.7.0", notes: ["seven"] }]);
  });

  it("shows an update that was requested and has not happened yet", () => {
    const result = view({ running: "0.5.0", offered: "0.7.0", target: "0.7.0", targetAt: AT });
    expect(result.pending).toEqual({ version: "0.7.0", at: AT });
  });

  it("shows no pending update once the machine reports that release", () => {
    const result = view({ running: "0.7.0", offered: "0.7.0", target: "0.7.0", targetAt: AT });
    expect(result.pending).toBeNull();
    expect(result.behind).toBe(false);
  });

  it("shows a pending update to a release the dashboard no longer offers", () => {
    // The dashboard moved on to 0.7.0 while this machine was told to take 0.6.0: it still is.
    const result = view({ running: "0.5.0", offered: "0.7.0", target: "0.6.0", targetAt: AT });
    expect(result.pending).toEqual({ version: "0.6.0", at: AT });
    expect(result.behind).toBe(true);
  });

  it("ignores a half-stored target: a version with no time is not a request", () => {
    expect(
      view({ running: "0.5.0", offered: "0.7.0", target: "0.6.0", targetAt: null }).pending,
    ).toBeNull();
  });

  it("says nothing about a release it has no notes for", () => {
    const result = view({ running: "0.5.0", offered: "9.9.9", target: null, targetAt: null });
    expect(result.behind).toBe(true);
    expect(result.changes).toEqual([]);
  });
});
