// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import type { InstallationReleaseView } from "@/lib/installations/release";

import { StatusTiles } from "./status-tiles";

afterEach(cleanup);

const upToDate: InstallationReleaseView = {
  running: "0.6.0",
  offered: "0.6.0",
  behind: false,
  changes: [],
  pending: null,
};

type Props = Parameters<typeof StatusTiles>[0];

function renderTiles(props: Partial<Props> = {}) {
  render(
    <StatusTiles
      state="connected"
      mode="Workspaces mode"
      lastSeen="2 minutes ago"
      lastSeenAt="2026-12-24T10:00:00Z"
      apply={{ desiredVersion: 4, appliedVersion: 4, state: "ok", error: null }}
      applyMessage={null}
      release={upToDate}
      agentVersion="1.4.0"
      chartVersion="0.9.1"
      selfcheck={{ passed: 12, failed: 0, skipped: 1, lockdown_enabled: true, checks: [] }}
      {...props}
    />,
  );
}

/** The tile with this title. */
const tile = (title: string) => screen.getByRole("heading", { name: title }).parentElement!;

describe("StatusTiles", () => {
  it("says how the machine, its settings, its release and its self-check are", () => {
    renderTiles();
    expect(screen.getAllByRole("heading").map((heading) => heading.textContent)).toEqual([
      "Machine",
      "Settings",
      "Release",
      "Self-check",
    ]);
    expect(tile("Machine").textContent).toMatch(
      /Connected.*Last seen 2 minutes ago.*Workspaces mode/,
    );
    expect(tile("Settings").textContent).toMatch(/Up to date \(v4\)/);
    expect(tile("Release").textContent).toMatch(
      /0\.6\.0.*Up to date.*Agent 1\.4\.0 · Chart 0\.9\.1/,
    );
    expect(tile("Self-check").textContent).toMatch(/12 passed, 0 failed/);
    expect(tile("Self-check").textContent).not.toMatch(/lockdown/i);
  });

  it("links to the release block when an update is available, and only then", () => {
    renderTiles({ release: { ...upToDate, running: "0.5.0", behind: true } });
    expect(
      within(tile("Release"))
        .getByRole("link", { name: "Update to 0.6.0 available" })
        .getAttribute("href"),
    ).toBe("#release-heading");
    cleanup();
    renderTiles();
    expect(within(tile("Release")).queryByRole("link")).toBeNull();
  });

  it("says an update was requested instead of offering it again", () => {
    renderTiles({
      release: {
        ...upToDate,
        running: "0.5.0",
        behind: true,
        pending: { version: "0.6.0", at: "2026-12-24T09:00:00Z" },
      },
    });
    expect(tile("Release").textContent).toMatch(/Update to 0\.6\.0 requested/);
    expect(within(tile("Release")).queryByRole("link")).toBeNull();
  });

  it("says when the machine reported no release, and when none is offered", () => {
    renderTiles({
      release: { ...upToDate, running: null, offered: null },
      agentVersion: null,
      chartVersion: null,
    });
    expect(tile("Release").textContent).toMatch(
      /Not reported.*No release offered.*Agent – · Chart –/,
    );
  });

  it("shows the agent's message when the settings failed to apply", () => {
    renderTiles({
      state: "error",
      apply: {
        desiredVersion: 5,
        appliedVersion: 4,
        state: "error",
        error: { code: "helm_failed", message: "The chart did not install." },
      },
      applyMessage: "The chart did not install.",
    });
    expect(tile("Settings").textContent).toMatch(/Failed: helm_failed/);
    expect(within(tile("Settings")).getByText("The chart did not install.")).toBeTruthy();
  });

  it("says when checks failed or the network lockdown is off, as the agent reported", () => {
    renderTiles({
      selfcheck: { passed: 10, failed: 2, skipped: 0, lockdown_enabled: false, checks: [] },
    });
    const selfcheck = tile("Self-check");
    expect(selfcheck.textContent).toMatch(/10 passed, 2 failed/);
    expect(selfcheck.textContent).toMatch(/Network lockdown is OFF/);
    expect(selfcheck.textContent).toMatch(/Reported by the agent/);
    expect(
      within(selfcheck).getByRole("link", { name: "See the checks" }).getAttribute("href"),
    ).toBe("#selfcheck-heading");
  });

  it("says when no self-check was reported", () => {
    renderTiles({ selfcheck: null });
    expect(tile("Self-check").textContent).toMatch(/Not reported yet/);
    expect(within(tile("Self-check")).queryByRole("link")).toBeNull();
  });
});
