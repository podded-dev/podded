// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const listInstallations = vi.fn();
vi.mock("@/lib/installations/list", () => ({ listInstallations: () => listInstallations() }));

const loadAttention = vi.fn();
vi.mock("@/lib/installations/load-attention", () => ({ loadAttention: () => loadAttention() }));

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));

import type { AttentionItem } from "@/lib/installations/attention";

import { InstallationsContent } from "./installations-content";

beforeEach(() => {
  listInstallations.mockReset();
  loadAttention.mockReset().mockResolvedValue(new Map());
});
afterEach(cleanup);

describe("InstallationsContent", () => {
  it("offers to add the first installation when there are none", async () => {
    listInstallations.mockResolvedValue([]);
    render(await InstallationsContent());
    expect(screen.getByRole("heading", { name: "No installations yet" })).toBeTruthy();
    const link = screen.getByRole("link", { name: "Add your first installation" });
    expect(link.getAttribute("href")).toBe("/installations/new");
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("lists the installations in a table otherwise", async () => {
    listInstallations.mockResolvedValue([
      {
        id: "i-1",
        name: "Server 1",
        state: "connected",
        last_seen_at: new Date().toISOString(),
        applied_version: 4,
        desired_version: 4,
        agent_version: "0.3.1",
        archived_at: null,
      },
    ]);
    render(await InstallationsContent());
    expect(screen.getByRole("table")).toBeTruthy();
    expect(screen.getByText("Server 1")).toBeTruthy();
    expect(screen.queryByText("No installations yet")).toBeNull();
  });

  describe("with an archived installation", () => {
    const row = (id: string, name: string, archived_at: string | null) => ({
      id,
      name,
      state: "ok",
      last_seen_at: null,
      applied_version: 1,
      desired_version: 1,
      agent_version: "0.3.1",
      archived_at,
    });
    const LIVE = row("i-1", "Server 1", null);
    const OLD = row("i-2", "Old server", "2026-12-29T10:00:00+00:00");

    it("leaves it out of the list, and says how many there are to show", async () => {
      listInstallations.mockResolvedValue([LIVE, OLD]);
      render(await InstallationsContent());
      expect(screen.getByText("Server 1")).toBeTruthy();
      expect(screen.queryByText("Old server")).toBeNull();
      expect(screen.getByRole("link", { name: "Show archived (1)" }).getAttribute("href")).toBe(
        "/installations?archived=1",
      );
    });

    it("lists it, marked, under Show archived", async () => {
      listInstallations.mockResolvedValue([LIVE, OLD]);
      render(await InstallationsContent({ showArchived: true }));
      expect(screen.getByText("Server 1")).toBeTruthy();
      expect(screen.getByRole("rowheader", { name: "Old server Archived" })).toBeTruthy();
      expect(screen.getAllByText("Archived")).toHaveLength(1);
      expect(screen.getByRole("link", { name: "Hide archived" }).getAttribute("href")).toBe(
        "/installations",
      );
    });

    it("does not claim there are no installations when every one is archived", async () => {
      listInstallations.mockResolvedValue([OLD]);
      render(await InstallationsContent());
      expect(screen.getByRole("heading", { name: "No installations in the list" })).toBeTruthy();
      expect(screen.queryByText("Old server")).toBeNull();
      expect(screen.getByRole("link", { name: "Show archived (1)" })).toBeTruthy();
    });

    it("offers no filter when nothing is archived", async () => {
      listInstallations.mockResolvedValue([LIVE]);
      render(await InstallationsContent());
      expect(screen.queryByRole("link", { name: /archived/i })).toBeNull();
    });
  });

  it("shows as many problems as the installation's Overview lists, without the update", async () => {
    listInstallations.mockResolvedValue([
      {
        id: "i-1",
        name: "Server 1",
        state: "connected",
        last_seen_at: new Date().toISOString(),
        applied_version: 4,
        desired_version: 4,
        agent_version: "0.3.1",
        archived_at: null,
      },
    ]);
    const items: AttentionItem[] = [
      { kind: "lockdown-off", text: "The lockdown is off.", href: "/a" },
      { kind: "refused-hosts", text: "3 hosts were refused.", href: "/b", things: 3 },
      { kind: "update", text: "An update is available.", href: "/c" },
    ];
    loadAttention.mockResolvedValue(new Map([["i-1", items]]));
    render(await InstallationsContent());
    expect(screen.getByText("2 things need your attention")).toBeTruthy();
  });

  it("lets a failed load reach the error boundary instead of showing an empty page", async () => {
    listInstallations.mockRejectedValue(new Error("Could not load installations."));
    await expect(InstallationsContent()).rejects.toThrow("Could not load installations.");
  });
});
