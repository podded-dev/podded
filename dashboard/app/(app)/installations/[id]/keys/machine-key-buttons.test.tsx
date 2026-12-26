// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const confirmKey = vi.fn();
const dismissKey = vi.fn();
vi.mock("./actions", () => ({
  confirmKey: (id: string, recipient: string) => confirmKey(id, recipient),
  dismissKey: (id: string, recipient: string) => dismissKey(id, recipient),
}));

import { ConfirmMachineKeyButton, DismissMachineKeyButton } from "./machine-key-buttons";

beforeEach(() => {
  confirmKey.mockReset();
  dismissKey.mockReset();
});
afterEach(cleanup);

const KEY = {
  recipient: "age1vgeer9f7gneyklx8hwhxrq3fxurcg5zhm4nzxrvt6ct54xdhy55sjjyp0x",
  fingerprint: "54fa 1757 4a45 eec0 713a ade2 33ce e992",
};

const dialog = () => screen.getByRole("alertdialog");
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const pressInDialog = (name: string) =>
  fireEvent.click(within(dialog()).getByRole("button", { name }));

describe("ConfirmMachineKeyButton", () => {
  const show = () =>
    render(
      <ConfirmMachineKeyButton installationId="abc" machineKey={KEY} label="Confirm this key" />,
    );

  it("asks first, repeating the fingerprint to compare: opening the dialog confirms nothing", () => {
    show();
    press("Confirm this key");
    expect(within(dialog()).getByText(KEY.fingerprint).tagName).toBe("CODE");
    expect(dialog().textContent).toMatch(/machine-key/);
    expect(confirmKey).not.toHaveBeenCalled();
  });

  it("confirms the key that was shown, for that installation", async () => {
    confirmKey.mockResolvedValue({ status: "ok" });
    show();
    press("Confirm this key");
    pressInDialog("Confirm");
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe("Machine key confirmed."),
    );
    expect(confirmKey).toHaveBeenCalledWith("abc", KEY.recipient);
  });

  it("shows a refusal in the dialog", async () => {
    confirmKey.mockResolvedValue({
      status: "error",
      message: "This key is no longer waiting for confirmation: reload the page.",
    });
    show();
    press("Confirm this key");
    pressInDialog("Confirm");
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/no longer waiting/));
  });

  it("does nothing when the dialog is cancelled", () => {
    show();
    press("Confirm this key");
    pressInDialog("Cancel");
    expect(confirmKey).not.toHaveBeenCalled();
  });
});

describe("DismissMachineKeyButton", () => {
  const show = () => render(<DismissMachineKeyButton installationId="abc" machineKey={KEY} />);

  it("says what dismissing means before anything happens", () => {
    show();
    press("Not this machine's key");
    const text = dialog().textContent ?? "";
    expect(within(dialog()).getByText(KEY.fingerprint).tagName).toBe("CODE");
    expect(text).toMatch(/never used/);
    expect(text).toMatch(/someone else may hold this machine's agent key/);
    expect(text).toMatch(/Revoke access/);
    expect(dismissKey).not.toHaveBeenCalled();
  });

  it("dismisses the key that was shown, for that installation", async () => {
    dismissKey.mockResolvedValue({ status: "ok" });
    show();
    press("Not this machine's key");
    pressInDialog("Dismiss the key");
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Key dismissed."));
    expect(dismissKey).toHaveBeenCalledWith("abc", KEY.recipient);
  });

  it("does nothing when the dialog is cancelled", () => {
    show();
    press("Not this machine's key");
    pressInDialog("Cancel");
    expect(dismissKey).not.toHaveBeenCalled();
  });
});
