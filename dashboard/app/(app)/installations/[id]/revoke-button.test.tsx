// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const revokeInstallation = vi.fn();
vi.mock("../actions", () => ({ revokeInstallation: (id: string) => revokeInstallation(id) }));

import { RevokeButton } from "./revoke-button";

beforeEach(() => revokeInstallation.mockReset());
afterEach(cleanup);

const open = () => fireEvent.click(screen.getByRole("button", { name: "Revoke access" }));

describe("RevokeButton", () => {
  it("revokes nothing until confirmed", () => {
    render(<RevokeButton installationId="abc" name="Paris office" />);
    open();
    expect(screen.getByText("Revoke access for Paris office?")).toBeTruthy();
    expect(revokeInstallation).not.toHaveBeenCalled();
  });

  it("revokes after confirmation and says so", async () => {
    revokeInstallation.mockResolvedValue({ status: "ok" });
    render(<RevokeButton installationId="abc" name="Paris office" />);
    open();
    const buttons = screen.getAllByRole("button", { name: "Revoke access" });
    fireEvent.click(buttons[buttons.length - 1]!);
    await waitFor(() => expect(screen.getByText("Access revoked.")).toBeTruthy());
    expect(revokeInstallation).toHaveBeenCalledWith("abc");
  });

  it("shows a refusal in the dialog", async () => {
    revokeInstallation.mockResolvedValue({ status: "error", message: "Not allowed." });
    render(<RevokeButton installationId="abc" name="Paris office" />);
    open();
    const buttons = screen.getAllByRole("button", { name: "Revoke access" });
    fireEvent.click(buttons[buttons.length - 1]!);
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Not allowed."));
  });
});
