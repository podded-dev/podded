// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const requestUpdate = vi.fn();
vi.mock("../actions", () => ({ requestUpdate: (id: string) => requestUpdate(id) }));

import { UpdateButton } from "./update-button";

beforeEach(() => requestUpdate.mockReset());
afterEach(cleanup);

const show = () =>
  render(<UpdateButton installationId="abc" name="Paris office" version="0.7.0" />);
const open = () => fireEvent.click(screen.getByRole("button", { name: "Update to 0.7.0" }));
const confirm = () => {
  const buttons = screen.getAllByRole("button", { name: "Update to 0.7.0" });
  fireEvent.click(buttons[buttons.length - 1]!);
};

describe("UpdateButton", () => {
  it("asks before anything happens: opening the dialog requests nothing", () => {
    show();
    open();
    expect(screen.getByText("Update Paris office to 0.7.0?")).toBeTruthy();
    expect(requestUpdate).not.toHaveBeenCalled();
  });

  it("carries the warning about what a restart costs", () => {
    show();
    open();
    // The sentence the ticket pins: a client decides with this in front of them.
    const text = screen.getByText(/Pods will restart/).textContent ?? "";
    expect(text).toContain("Pods will restart.");
    expect(text).toContain("Work in /home is kept");
    expect(text).toContain("running sessions and anything installed outside /home are lost");
  });

  it("requests the update for that installation once confirmed, and says it is not immediate", async () => {
    requestUpdate.mockResolvedValue({ status: "ok", version: "0.7.0" });
    show();
    open();
    confirm();
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toMatch(
        /Update to 0\.7\.0 requested\. The machine applies it at its next check/,
      ),
    );
    expect(requestUpdate).toHaveBeenCalledWith("abc");
  });

  it("shows a refusal in the dialog", async () => {
    requestUpdate.mockResolvedValue({ status: "error", message: "Not allowed." });
    show();
    open();
    confirm();
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Not allowed."));
  });

  it("does nothing when the dialog is cancelled", () => {
    show();
    open();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(requestUpdate).not.toHaveBeenCalled();
  });
});
