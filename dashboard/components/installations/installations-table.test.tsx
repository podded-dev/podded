// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import type { InstallationRow } from "@/lib/installations/row";

import { InstallationsTable } from "./installations-table";

afterEach(cleanup);

const NOW = new Date("2026-11-05T12:00:00.000Z");
const ago = (seconds: number) => new Date(NOW.getTime() - seconds * 1000).toISOString();

const row = (overrides: Partial<InstallationRow>): InstallationRow => ({
  id: "i-1",
  name: "Server 1",
  state: "connected",
  last_seen_at: ago(30),
  applied_version: 4,
  desired_version: 5,
  agent_version: "0.3.1",
  archived_at: null,
  ...overrides,
});

describe("InstallationsTable", () => {
  it("shows name, state, last seen, applied / saved version and agent version", () => {
    render(<InstallationsTable rows={[row({})]} attention={{}} now={NOW} />);
    const cells = within(screen.getByRole("row", { name: /Server 1/ }));
    expect(cells.getByRole("rowheader").textContent).toBe("Server 1");
    expect(cells.getByText("Connected")).toBeTruthy();
    expect(cells.getByText("Just now")).toBeTruthy();
    expect(cells.getByText("v4 / v5")).toBeTruthy();
    expect(cells.getByText("0.3.1")).toBeTruthy();
  });

  it("links the name to the installation's page", () => {
    render(
      <InstallationsTable rows={[row({ id: "i-9", name: "Server 9" })]} attention={{}} now={NOW} />,
    );
    const link = screen.getByRole("link", { name: "Server 9" });
    expect(link.getAttribute("href")).toBe("/installations/i-9");
  });

  it("says how many problems an installation's Overview lists, and nothing when none", () => {
    const counts = (problems: number) => ({ problems, blockedHosts: 0, keys: 0 });
    render(
      <InstallationsTable
        rows={[row({}), row({ id: "i-2", name: "Server 2" }), row({ id: "i-3", name: "Server 3" })]}
        attention={{ "i-1": counts(3), "i-2": counts(1), "i-3": counts(0) }}
        now={NOW}
      />,
    );
    const name = (server: RegExp) =>
      within(screen.getByRole("row", { name: server })).getByRole("rowheader");
    expect(within(name(/Server 1/)).getByText("3 things need your attention")).toBeTruthy();
    expect(
      within(name(/Server 1/))
        .getByText("3")
        .getAttribute("aria-hidden"),
    ).toBe("true");
    expect(within(name(/Server 2/)).getByText("1 thing needs your attention")).toBeTruthy();
    expect(name(/Server 3/).textContent).toBe("Server 3");
  });

  it("labels its columns", () => {
    render(<InstallationsTable rows={[row({})]} attention={{}} now={NOW} />);
    const headers = screen.getAllByRole("columnheader").map((cell) => cell.textContent);
    expect(headers).toEqual(["Name", "State", "Last seen", "Applied / saved", "Agent", "Actions"]);
  });

  it("works the state out from last_seen_at, so a silent machine is Offline whatever it last said", () => {
    render(
      <InstallationsTable
        rows={[row({ state: "applying", last_seen_at: ago(600) })]}
        attention={{}}
        now={NOW}
      />,
    );
    expect(screen.getByText("Offline")).toBeTruthy();
    expect(screen.queryByText("Applying")).toBeNull();
  });

  it("shows a pending, never-seen installation without inventing values", () => {
    render(
      <InstallationsTable
        rows={[
          row({
            state: "pending",
            last_seen_at: null,
            applied_version: null,
            desired_version: null,
            agent_version: null,
          }),
        ]}
        attention={{}}
        now={NOW}
      />,
    );
    const cells = within(screen.getByRole("row", { name: /Server 1/ }));
    expect(cells.getByText("Pending")).toBeTruthy();
    expect(cells.getByText("Never")).toBeTruthy();
    expect(cells.getByText("– / –")).toBeTruthy();
    expect(cells.getAllByText("–")).toHaveLength(1);
  });

  it("keeps the order it is given (newest first is the caller's job)", () => {
    render(
      <InstallationsTable
        rows={[row({ id: "b", name: "Newer" }), row({ id: "a", name: "Older" })]}
        attention={{}}
        now={NOW}
      />,
    );
    const names = screen.getAllByRole("rowheader").map((cell) => cell.textContent);
    expect(names).toEqual(["Newer", "Older"]);
  });

  it("renders a name as plain text, never as markup", () => {
    render(
      <InstallationsTable
        rows={[row({ name: "<img src=x onerror=alert(1)>" })]}
        attention={{}}
        now={NOW}
      />,
    );
    expect(screen.getByRole("rowheader").textContent).toBe("<img src=x onerror=alert(1)>");
    expect(document.querySelector("img")).toBeNull();
  });

  it("has an actions menu on each row, named after its installation", () => {
    render(
      <InstallationsTable
        rows={[row({ id: "i-1", name: "Server 1" }), row({ id: "i-2", name: "Server 2" })]}
        attention={{}}
        now={NOW}
      />,
    );
    expect(screen.getByRole("button", { name: "Actions for Server 1" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Actions for Server 2" })).toBeTruthy();
  });
});
