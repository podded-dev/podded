// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import Link from "next/link";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const restoreInstallation = vi.fn();
vi.mock("../actions", () => ({ restoreInstallation: (id: string) => restoreInstallation(id) }));

import { ArchivedInstallation } from "./archived-installation";

const save = vi.fn();
beforeEach(() => {
  restoreInstallation.mockReset();
  save.mockReset();
  render(
    <ArchivedInstallation installationId="abc" archivedAt="2026-12-29T23:30:00+00:00">
      <p>v1 saved by ana@acme.test</p>
      <Link href="/installations/abc/history">History</Link>
      <button onClick={save}>Save</button>
    </ArchivedInstallation>,
  );
});
afterEach(cleanup);

describe("ArchivedInstallation", () => {
  it("marks the page as archived, with the date, and says it is read-only", () => {
    const note = screen.getByRole("status");
    expect(note.textContent).toContain("Archived on 29 Dec 2026");
    expect(note.textContent).toMatch(/read-only/);
  });

  it("keeps the page readable and its links working, and its controls off", () => {
    expect(screen.getByText("v1 saved by ana@acme.test")).toBeTruthy();
    expect(screen.getByRole("link", { name: "History" })).toBeTruthy();
    const button = screen.getByRole("button", { name: "Save" });
    expect(button.matches(":disabled")).toBe(true);
    button.click(); // what a browser does with a click: nothing, on a disabled button
    expect(save).not.toHaveBeenCalled();
  });

  it("restores the installation", async () => {
    restoreInstallation.mockResolvedValue({ status: "ok" });
    const restore = screen.getByRole("button", { name: "Restore to the list" });
    expect(restore.matches(":disabled")).toBe(false);
    fireEvent.click(restore);
    await waitFor(() => expect(restoreInstallation).toHaveBeenCalledExactlyOnceWith("abc"));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows a refusal", async () => {
    restoreInstallation.mockResolvedValue({ status: "error", message: "Not allowed." });
    fireEvent.click(screen.getByRole("button", { name: "Restore to the list" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Not allowed."));
  });
});
