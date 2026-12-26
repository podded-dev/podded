import { describe, expect, it } from "vitest";

import { previewsResponseSchema } from "@/lib/contracts";

import {
  type PreviewRow,
  newPreviewId,
  previewHostname,
  repoUrlOf,
  wantedPreviews,
} from "./previews";

describe("repoUrlOf", () => {
  it("is the https clone address, in lowercase, as Contract 1 lists it", () => {
    expect(repoUrlOf("Acme/API")).toBe("https://github.com/acme/api.git");
  });
});

describe("newPreviewId", () => {
  it("is pv and ten of a-z0-9, and new each time", () => {
    const ids = new Set(Array.from({ length: 50 }, () => newPreviewId()));
    expect(ids.size).toBe(50);
    for (const id of ids) expect(id).toMatch(/^pv[a-z0-9]{10}$/);
  });
});

describe("previewHostname", () => {
  it("is pr-<n>-<repository name> under the domain", () => {
    expect(previewHostname(42, "https://github.com/acme/api.git", "acme-previews.com")).toBe(
      "pr-42-api.acme-previews.com",
    );
  });

  it("turns anything outside a-z0-9 into -", () => {
    expect(previewHostname(7, "https://github.com/acme/web_app.v2.git", "p.dev")).toBe(
      "pr-7-web-app-v2.p.dev",
    );
  });

  it("cuts the name so the label fits 63 characters, never ending with -", () => {
    const name = "a".repeat(56) + "-b" + "c".repeat(20);
    const host = previewHostname(42, `https://github.com/acme/${name}.git`, "p.dev");
    const label = host.split(".")[0];
    expect(label).toBe("pr-42-" + "a".repeat(56));
    expect(label.length).toBeLessThanOrEqual(63);
  });

  it("keeps the whole hostname within 253 characters under a long domain", () => {
    const domain = `${"d".repeat(60)}.${"e".repeat(60)}.${"f".repeat(60)}.${"g".repeat(15)}.com`;
    const host = previewHostname(
      1_000_000_000,
      `https://github.com/acme/${"r".repeat(80)}.git`,
      domain,
    );
    expect(host.length).toBeLessThanOrEqual(253);
    expect(host.endsWith(`.${domain}`)).toBe(true);
  });

  it("adds -<2 hex> when asked, still within 63 characters", () => {
    const host = previewHostname(
      42,
      `https://github.com/acme/${"x".repeat(80)}.git`,
      "p.dev",
      "1f",
    );
    const label = host.split(".")[0];
    expect(label).toMatch(/^pr-42-x+-1f$/);
    expect(label.length).toBe(63);
  });

  it("is just pr-<n> for a name with nothing left", () => {
    expect(previewHostname(3, "https://github.com/acme/___.git", "p.dev")).toBe("pr-3.p.dev");
  });
});

const NOW = new Date("2026-12-10T12:00:00Z");
const SETTINGS = {
  domain: "acme-previews.com",
  maxRunning: 2,
  ttlDays: 7,
  repos: [
    { url: "https://github.com/acme/api.git", role: "backend" },
    { url: "https://github.com/acme/web.git", role: "frontend" },
  ],
};

function row(overrides: Partial<PreviewRow> = {}): PreviewRow {
  return {
    id: "pvaaaaaaaaaa",
    repo_url: "https://github.com/acme/api.git",
    pr_number: 42,
    head_sha: "4f1c0e2a9b7d6c5e4f3a2b1c0d9e8f7a6b5c4d3e",
    generation: 3,
    hostname: "pr-42-api.acme-previews.com",
    pr_state: "open",
    stopped_by_user: false,
    last_push_at: "2026-12-10T11:00:00Z",
    suspended: false,
    ...overrides,
  };
}

describe("wantedPreviews", () => {
  it("lists an open preview as the contract says", () => {
    const answer = wantedPreviews([row()], SETTINGS, NOW);
    expect(answer).toEqual({
      previews: [
        {
          id: "pvaaaaaaaaaa",
          repo: "https://github.com/acme/api.git",
          pr: 42,
          sha: "4f1c0e2a9b7d6c5e4f3a2b1c0d9e8f7a6b5c4d3e",
          generation: 3,
          hostname: "pr-42-api.acme-previews.com",
        },
      ],
    });
    expect(previewsResponseSchema.parse(answer)).toEqual(answer);
  });

  it("wants nothing without previews in the settings", () => {
    expect(wantedPreviews([row()], undefined, NOW)).toEqual({ previews: [] });
  });

  it.each<[string, Partial<PreviewRow>]>([
    ["closed", { pr_state: "closed" }],
    ["a draft", { pr_state: "draft" }],
    ["stopped by a user", { stopped_by_user: true }],
    ["of a suspended GitHub installation", { suspended: true }],
    [
      "of a repository no longer in previews.repos",
      { repo_url: "https://github.com/acme/old.git" },
    ],
    ["past its TTL", { last_push_at: "2026-12-03T11:59:59Z" }],
  ])("drops a preview %s", (_name, overrides) => {
    expect(wantedPreviews([row(overrides)], SETTINGS, NOW).previews).toEqual([]);
  });

  it("keeps a preview pushed exactly within the TTL", () => {
    expect(
      wantedPreviews([row({ last_push_at: "2026-12-03T12:00:01Z" })], SETTINGS, NOW).previews,
    ).toHaveLength(1);
  });

  it("honours maxRunning, keeping the most recently pushed", () => {
    const rows = [
      row({
        id: "pvold0000000",
        pr_number: 1,
        hostname: "pr-1-api.acme-previews.com",
        last_push_at: "2026-12-10T08:00:00Z",
      }),
      row({
        id: "pvnew0000000",
        pr_number: 2,
        hostname: "pr-2-api.acme-previews.com",
        last_push_at: "2026-12-10T11:00:00Z",
      }),
      row({
        id: "pvmid0000000",
        pr_number: 3,
        hostname: "pr-3-api.acme-previews.com",
        last_push_at: "2026-12-10T10:00:00Z",
      }),
    ];
    expect(wantedPreviews(rows, SETTINGS, NOW).previews.map((p) => p.id)).toEqual([
      "pvnew0000000",
      "pvmid0000000",
    ]);
  });

  it("moves a kept hostname under a domain the settings changed", () => {
    const answer = wantedPreviews([row()], { ...SETTINGS, domain: "review.acme.dev" }, NOW);
    expect(answer.previews[0].hostname).toBe("pr-42-api.review.acme.dev");
  });
});
