// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const archiveInstallation = vi.fn();
vi.mock("../actions", () => ({ archiveInstallation: (id: string) => archiveInstallation(id) }));

import { ArchiveButton } from "./archive-button";

beforeEach(() => archiveInstallation.mockReset());
afterEach(cleanup);

const open = () => {
  render(<ArchiveButton installationId="abc" name="Paris office" />);
  fireEvent.click(screen.getByRole("button", { name: "Archive" }));
};
const confirm = () => fireEvent.click(screen.getAllByRole("button", { name: "Archive" }).at(-1)!);

describe("ArchiveButton", () => {
  it("archives nothing until confirmed, and says nothing is deleted", () => {
    open();
    expect(screen.getByText("Archive Paris office?")).toBeTruthy();
    expect(screen.getByRole("alertdialog").textContent).toMatch(/Nothing is deleted/);
    // Restore is on the installation's own pages; the list only leads to them.
    expect(screen.getByRole("alertdialog").textContent).toMatch(/restore it from its own page/);
    expect(archiveInstallation).not.toHaveBeenCalled();
  });

  it("archives after confirmation, and closes", async () => {
    archiveInstallation.mockResolvedValue({ status: "ok" });
    open();
    confirm();
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(archiveInstallation).toHaveBeenCalledExactlyOnceWith("abc");
  });

  it("shows a refusal in the dialog", async () => {
    archiveInstallation.mockResolvedValue({ status: "error", message: "Not allowed." });
    open();
    confirm();
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Not allowed."));
  });
});
