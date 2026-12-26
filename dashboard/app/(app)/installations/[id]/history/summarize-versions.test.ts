import { describe, expect, it } from "vitest";

import type { Settings } from "@/lib/contracts";

import { type StoredVersion, summarizeVersions } from "./summarize-versions";

const EMBED = { alias: "embed", ollama: "nomic-embed-text" };
const m15 = { alias: "qwen-1.5b", ollama: "qwen2.5:1.5b" };
const m05 = { alias: "qwen-0.5b", ollama: "qwen2.5:0.5b" };

const settings = (
  chat = [m15],
  groups = [{ alias: "hr", models: ["qwen-1.5b", "embed"] }],
): Settings => ({
  models: { chat, embedding: EMBED },
  groups,
});

const stored = (
  version: number,
  value: unknown,
  overrides: Partial<StoredVersion> = {},
): StoredVersion => ({
  version,
  settings: value,
  createdAt: `2026-11-0${version}T10:00:00Z`,
  author: "admin@example.com",
  ...overrides,
});

describe("summarizeVersions", () => {
  it("lists the newest version first and marks only that one as the latest", () => {
    const rows = summarizeVersions([stored(1, settings()), stored(2, settings([m15, m05]))]);
    expect(rows.map((r) => [r.version, r.isLatest])).toEqual([
      [2, true],
      [1, false],
    ]);
  });

  it("calls the first version the first version", () => {
    const [row] = summarizeVersions([stored(1, settings())]);
    expect(row.summary).toBe("First version");
  });

  it("summarizes each version against the one before it, not against the latest", () => {
    const v1 = settings();
    const v2 = settings([m15, m05]);
    const v3 = settings([m05], [{ alias: "hr", models: ["qwen-0.5b", "embed"] }]);
    const rows = summarizeVersions([stored(1, v1), stored(2, v2), stored(3, v3)]);
    expect(rows.find((r) => r.version === 2)?.summary).toBe('Model "qwen-0.5b" added');
    expect(rows.find((r) => r.version === 3)?.summary).toBe(
      'Model "qwen-1.5b" removed; Group "hr" models changed: added qwen-0.5b, removed qwen-1.5b',
    );
  });

  it("keeps the summary short: the first three changes and how many more", () => {
    const many = settings([
      m15,
      m05,
      { alias: "a", ollama: "a:1" },
      { alias: "b", ollama: "b:1" },
      { alias: "c", ollama: "c:1" },
    ]);
    const rows = summarizeVersions([stored(1, settings()), stored(2, many)]);
    expect(rows[0].summary).toBe(
      'Model "qwen-0.5b" added; Model "a" added; Model "b" added; and 1 more',
    );
  });

  it("says so when only the order changed", () => {
    const rows = summarizeVersions([
      stored(1, settings([m15, m05])),
      stored(2, settings([m05, m15])),
    ]);
    expect(rows[0].summary).toBe("Order of the models or groups changed");
  });

  it("carries the date and the author as given, and an unknown author as null", () => {
    const rows = summarizeVersions([stored(1, settings(), { author: null })]);
    expect(rows[0]).toMatchObject({ createdAt: "2026-11-01T10:00:00Z", author: null });
  });

  it("does not offer a restore for settings it cannot read, and does not guess their summary", () => {
    const rows = summarizeVersions([
      stored(1, settings()),
      stored(2, { models: "broken" }),
      stored(3, settings()),
    ]);
    const byVersion = (n: number) => rows.find((r) => r.version === n)!;
    expect(byVersion(2)).toMatchObject({
      settings: null,
      summary: "These settings could not be read",
    });
    expect(byVersion(3)).toMatchObject({ summary: "Changes could not be summarized" });
    expect(byVersion(1).settings).not.toBeNull();
  });

  it("offers the parsed settings of a readable version, for the restore step", () => {
    const [row] = summarizeVersions([stored(1, settings())]);
    expect(row.settings).toEqual(settings());
  });

  it("summarizes versions of roles and pods, and offers them for a restore", () => {
    const role = {
      alias: "backend",
      repos: [],
      tools: ["claude-code"],
      egressHosts: [],
      mounts: [],
    };
    const v1 = { roles: [role], pods: [] };
    const v2 = { roles: [{ ...role, tools: ["codex"] }], pods: [] };
    const rows = summarizeVersions([stored(1, v1), stored(2, v2)], "workspaces");
    expect(rows.map((r) => r.summary)).toEqual([
      'Role "backend" changed: tools added codex, removed claude-code',
      "First version",
    ]);
    expect(rows[1].settings).toEqual(v1);
  });

  it("does not offer a restore for a version of the other mode, but still summarizes it", () => {
    const roles = {
      roles: [{ alias: "backend", repos: [], tools: [], egressHosts: [], mounts: [] }],
      pods: [],
    };
    const rows = summarizeVersions([stored(1, settings()), stored(2, roles)], "workspaces");
    expect(rows.map((r) => [r.summary, r.settings])).toEqual([
      ['Role "backend" added', roles],
      ["First version", null],
    ]);
  });

  it("says so when only the order of the roles changed", () => {
    const role = { alias: "a", repos: [], tools: [], egressHosts: [], mounts: [] };
    const rows = summarizeVersions([
      stored(1, { roles: [role, { ...role, alias: "b" }], pods: [] }),
      stored(2, { roles: [{ ...role, alias: "b" }, role], pods: [] }),
    ]);
    expect(rows[0].summary).toBe("Order of the roles or pods changed");
  });

  it("is empty when there are no versions", () => {
    expect(summarizeVersions([])).toEqual([]);
  });

  it("does not depend on the order it is given", () => {
    const rows = summarizeVersions([stored(2, settings([m15, m05])), stored(1, settings())]);
    expect(rows.map((r) => r.version)).toEqual([2, 1]);
    expect(rows[0].summary).toBe('Model "qwen-0.5b" added');
  });
});
