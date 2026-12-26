// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const listInstallations = vi.fn();
vi.mock("@/lib/installations/list", () => ({ listInstallations: () => listInstallations() }));

import { InstallationsContent } from "./installations-content";

beforeEach(() => {
  listInstallations.mockReset();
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
      },
    ]);
    render(await InstallationsContent());
    expect(screen.getByRole("table")).toBeTruthy();
    expect(screen.getByText("Server 1")).toBeTruthy();
    expect(screen.queryByText("No installations yet")).toBeNull();
  });

  it("lets a failed load reach the error boundary instead of showing an empty page", async () => {
    listInstallations.mockRejectedValue(new Error("Could not load installations."));
    await expect(InstallationsContent()).rejects.toThrow("Could not load installations.");
  });
});
