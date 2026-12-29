// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { RowActions } from "./row-actions";

afterEach(cleanup);

async function click(element: HTMLElement) {
  await act(async () => {
    fireEvent.pointerDown(element, { button: 0, pointerType: "mouse" });
    fireEvent.mouseDown(element, { button: 0 });
    fireEvent.pointerUp(element, { button: 0, pointerType: "mouse" });
    fireEvent.mouseUp(element, { button: 0 });
    fireEvent.click(element, { button: 0 });
  });
}

async function openMenu(archived = false) {
  render(<RowActions installationId="i-1" name="Server 1" archived={archived} />);
  await click(screen.getByRole("button", { name: "Actions for Server 1" }));
  await screen.findByRole("menu"); // the popup mounts a moment after the click
}

describe("RowActions", () => {
  it("is a button named after the installation, closed until used", () => {
    render(<RowActions installationId="i-1" name="Server 1" archived={false} />);
    expect(screen.getByRole("button", { name: "Actions for Server 1" })).toBeTruthy();
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("offers the overview, the settings editor and the history", async () => {
    await openMenu();
    const items = screen
      .getAllByRole("menuitem")
      .map((a) => [a.textContent, a.getAttribute("href")]);
    expect(items).toEqual([
      ["Overview", "/installations/i-1"],
      ["Edit settings", "/installations/i-1/settings"],
      ["Settings history", "/installations/i-1/history"],
    ]);
  });

  it("does not offer to edit the settings of an archived installation", async () => {
    await openMenu(true);
    expect(screen.getAllByRole("menuitem").map((a) => a.textContent)).toEqual([
      "Overview",
      "Settings history",
    ]);
  });

  it("does not offer to revoke access", async () => {
    await openMenu();
    expect(screen.queryByRole("menuitem", { name: /revoke/i })).toBeNull();
  });
});
