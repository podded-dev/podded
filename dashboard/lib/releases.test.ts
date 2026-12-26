import { describe, expect, it } from "vitest";

import { RELEASE_VERSION_PATTERN } from "./contracts";
import { RELEASES, changesBetween, compareVersions, isNewer } from "./releases";

describe("the release catalog", () => {
  it("lists every release newest first, each with at least one note", () => {
    expect(RELEASES.length).toBeGreaterThan(0);
    for (const release of RELEASES) {
      expect(release.notes.length).toBeGreaterThan(0);
      for (const note of release.notes) expect(note.trim()).toBe(note);
    }
    const versions = RELEASES.map((release) => release.version);
    expect(versions).toEqual([...versions].sort(compareVersions).reverse());
    expect(new Set(versions).size).toBe(versions.length);
  });

  it("holds only versions the contract would accept from a machine", () => {
    for (const release of RELEASES) {
      expect(RELEASE_VERSION_PATTERN.test(release.version)).toBe(true);
    }
  });

  // Two patterns describe a release version: the contract's (lib/contracts/agent-api.ts, which
  // decides what a machine may be told to install) and this file's, which captures the parts so
  // they can be ordered. They must accept the same strings, or the dashboard would offer a version
  // it cannot place, or refuse to place one it offered.
  it.each(["0.1.0", "1.2.3", "10.20.30", "1.0.0-rc.1", "1.0.0-alpha"])(
    "%s is a version to both patterns",
    (value) => {
      expect(RELEASE_VERSION_PATTERN.test(value)).toBe(true);
      // Only a version this file parses too is ever ahead of an older one.
      expect(isNewer(value, "0.0.1")).toBe(true);
    },
  );

  it.each(["v1.2.3", "1.2", "1.2.3.4", "1.2.3-", "1.2.3; id", "1.2.3 ", "latest", ""])(
    "%j is a version to neither",
    (value) => {
      expect(RELEASE_VERSION_PATTERN.test(value)).toBe(false);
      // Not parsed here either, so it is never called newer than anything.
      expect(isNewer(value, "0.0.1")).toBe(false);
      expect(isNewer(value, null)).toBe(false);
    },
  );
});

describe("compareVersions", () => {
  it.each([
    ["0.5.0", "0.6.0"],
    ["0.9.0", "0.10.0"],
    ["1.0.0", "1.0.1"],
    ["0.9.9", "1.0.0"],
    // A pre-release comes before the release it leads to.
    ["1.0.0-rc.1", "1.0.0"],
    ["1.0.0-rc.1", "1.0.0-rc.2"],
  ])("orders %s before %s", (low, high) => {
    expect(compareVersions(low, high)).toBeLessThan(0);
    expect(compareVersions(high, low)).toBeGreaterThan(0);
  });

  it("calls the same version equal", () => {
    expect(compareVersions("1.2.3", "1.2.3")).toBe(0);
  });
});

describe("isNewer", () => {
  it("is true only when the candidate is ahead of what is running", () => {
    expect(isNewer("0.6.0", "0.5.0")).toBe(true);
    expect(isNewer("0.5.0", "0.6.0")).toBe(false);
    expect(isNewer("0.5.0", "0.5.0")).toBe(false);
  });

  it("is true when nothing is running yet: there is no version to compare with", () => {
    expect(isNewer("0.6.0", null)).toBe(true);
  });

  it("is false when either version is not a version we understand", () => {
    expect(isNewer("latest", "0.5.0")).toBe(false);
    expect(isNewer("0.6.0", "whatever the machine said")).toBe(false);
  });
});

describe("changesBetween", () => {
  const catalog = [
    { version: "0.7.0", notes: ["seven"] },
    { version: "0.6.0", notes: ["six"] },
    { version: "0.5.0", notes: ["five"] },
  ];

  it("lists the releases after the one running, up to the one on offer, newest first", () => {
    expect(changesBetween("0.5.0", "0.7.0", catalog)).toEqual([
      { version: "0.7.0", notes: ["seven"] },
      { version: "0.6.0", notes: ["six"] },
    ]);
  });

  it("is empty when the machine already runs what is on offer", () => {
    expect(changesBetween("0.7.0", "0.7.0", catalog)).toEqual([]);
  });

  it("is empty when the machine runs something newer than what is on offer", () => {
    expect(changesBetween("0.7.0", "0.6.0", catalog)).toEqual([]);
  });

  it("shows only the release on offer when nothing is known about what runs", () => {
    expect(changesBetween(null, "0.6.0", catalog)).toEqual([{ version: "0.6.0", notes: ["six"] }]);
    expect(changesBetween("not a version", "0.6.0", catalog)).toEqual([
      { version: "0.6.0", notes: ["six"] },
    ]);
  });

  it("is empty when the release on offer is not in the catalog", () => {
    expect(changesBetween("0.5.0", "0.9.0", catalog)).toEqual([]);
  });
});
