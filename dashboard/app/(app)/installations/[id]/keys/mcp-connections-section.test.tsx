// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { McpConnectionRow, McpConnectionStatus } from "@/lib/installations/mcp-connections";

const makeLink = vi.fn();
const removeToken = vi.fn();
vi.mock("./actions", () => ({
  makeConnectLink: (...args: unknown[]) => makeLink(...args),
  removeMcpToken: (...args: unknown[]) => removeToken(...args),
}));

import { McpConnectionsSection } from "./mcp-connections-section";

const INSTALLATION = "0b8f6a3e-2c1d-4f7a-9e55-3d2a1c4b6e70";
const TOKEN = "mcl_" + "A".repeat(43);

const row = (
  podId: string,
  status: McpConnectionStatus,
  patch: Partial<McpConnectionRow> = {},
): McpConnectionRow => ({
  podId,
  owner: "Alice Martin",
  role: "backend",
  link: null,
  connectable: true,
  servers: [
    {
      name: "linear",
      title: "Linear",
      status,
      removable: ["connected", "waiting", "problem", "unused"].includes(status.kind),
    },
  ],
  ...patch,
});

const show = (rows: McpConnectionRow[], canManage = true) =>
  render(<McpConnectionsSection installationId={INSTALLATION} rows={rows} canManage={canManage} />);
const podRow = (podId: string) => screen.getByRole("row", { name: new RegExp(podId) });

beforeEach(() => {
  makeLink.mockReset().mockResolvedValue({
    status: "ok",
    token: TOKEN,
    expiresAt: "2026-12-24T10:00:00+00:00",
  });
  removeToken.mockReset().mockResolvedValue({ status: "ok" });
});
afterEach(cleanup);

describe("McpConnectionsSection", () => {
  it("shows, per pod and service, whether it is connected and since when, never a key", () => {
    show([
      row("alice-backend", { kind: "connected", since: "2026-12-22T09:00:00Z" }),
      row("bob-backend", { kind: "not-connected" }, { owner: "Bob" }),
    ]);
    const alice = within(podRow("alice-backend"));
    expect(alice.getByText("Alice Martin")).toBeTruthy();
    expect(alice.getByText("Linear")).toBeTruthy();
    expect(alice.getByText(/Connected since 22 Dec 2026/)).toBeTruthy();
    expect(within(podRow("bob-backend")).getByText("Not connected")).toBeTruthy();
  });

  it.each([
    [{ kind: "waiting", since: "2026-12-22T09:00:00Z" }, /Saved, waiting for the machine/],
    [{ kind: "on-machine" }, /Set on the machine/],
    [{ kind: "unused" }, /not used: the role no longer names/],
    [{ kind: "problem", reason: "cannot_be_opened" }, /machine cannot open it/],
    [{ kind: "problem", reason: "invalid" }, /machine refused it/],
    [{ kind: "problem", reason: "older_version_refused" }, /older than one the machine/],
    [{ kind: "problem", reason: "destination_changed" }, /another address/],
  ] as const)("says %j in words", (status, words) => {
    show([row("alice-backend", status)]);
    expect(within(podRow("alice-backend")).getByText(words)).toBeTruthy();
  });

  it("makes a connect link for a pod and shows it once, with when it expires", async () => {
    show([row("alice-backend", { kind: "not-connected" })]);
    fireEvent.click(screen.getByRole("button", { name: "Make a connect link for alice-backend" }));
    await waitFor(() => expect(makeLink).toHaveBeenCalledWith(INSTALLATION, "alice-backend"));
    // The token is in the fragment: a browser sends it to no server.
    expect(await screen.findByText(`${window.location.origin}/connect#${TOKEN}`)).toBeTruthy();
    expect(document.body.textContent).toMatch(/shown once/i);
    expect(document.body.textContent).toMatch(/24 Dec 2026/);
    expect(document.body.textContent).toMatch(/Alice Martin/);
  });

  it("says why a link could not be made", async () => {
    makeLink.mockResolvedValue({ status: "error", message: "You are not allowed to do that." });
    show([row("alice-backend", { kind: "not-connected" })]);
    fireEvent.click(screen.getByRole("button", { name: "Make a connect link for alice-backend" }));
    expect((await screen.findByRole("alert")).textContent).toBe("You are not allowed to do that.");
  });

  it("says a link already waits for the pod's developer, and until when", () => {
    show([
      row(
        "alice-backend",
        { kind: "not-connected" },
        { link: { expiresAt: "2026-12-24T10:00:00Z" } },
      ),
    ]);
    expect(within(podRow("alice-backend")).getByText(/A link waits .* 24 Dec 2026/)).toBeTruthy();
  });

  it("removes a pod's token behind a dialog that says what it does not do", async () => {
    show([row("alice-backend", { kind: "connected", since: "2026-12-22T09:00:00Z" })]);
    fireEvent.click(
      screen.getByRole("button", { name: "Remove the Linear token of alice-backend" }),
    );
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toMatch(/does not revoke/);
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
    await waitFor(() =>
      expect(removeToken).toHaveBeenCalledWith(INSTALLATION, "alice-backend", "linear"),
    );
  });

  it("offers no link for a pod whose role names no MCP server, only the removal of what it left", () => {
    show([row("carol-data", { kind: "unused" }, { connectable: false })]);
    expect(screen.queryByRole("button", { name: /connect link/ })).toBeNull();
    expect(
      screen.getByRole("button", { name: "Remove the Linear token of carol-data" }),
    ).toBeTruthy();
  });

  it("offers no removal where no token is stored here", () => {
    show([
      row("alice-backend", { kind: "not-connected" }),
      row("bob-backend", { kind: "on-machine" }),
    ]);
    expect(screen.queryByRole("button", { name: /^Remove/ })).toBeNull();
  });

  it("offers nothing to change to someone who may not manage the installation", () => {
    show([row("alice-backend", { kind: "connected", since: "2026-12-22T09:00:00Z" })], false);
    expect(screen.queryByRole("button")).toBeNull();
    expect(document.body.textContent).toMatch(/An owner or admin makes connect links/);
  });

  it("points to the Roles page while no pod's role names an MCP server", () => {
    show([]);
    const link = screen.getByRole("link", { name: /Roles/ });
    expect(link.getAttribute("href")).toBe(`/installations/${INSTALLATION}/roles`);
    expect(screen.queryByRole("table")).toBeNull();
  });
});
