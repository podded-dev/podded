// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { InstallCommandBox } from "./install-command-box";

const COMMAND =
  "curl -fsSL https://dashboard.example.com/install.sh | sudo bash -s -- --agent-token enr_abc";

function mockClipboard(writeText: (text: string) => Promise<void>) {
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  Reflect.deleteProperty(navigator, "clipboard");
});

const click = () =>
  act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Copy command" }));
    await vi.advanceTimersByTimeAsync(0);
  });

describe("InstallCommandBox", () => {
  it("shows the command as text", () => {
    render(<InstallCommandBox command={COMMAND} />);
    expect(screen.getByText(COMMAND)).toBeTruthy();
  });

  it("copies exactly the command to the clipboard and says so", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    mockClipboard(writeText);
    render(<InstallCommandBox command={COMMAND} />);
    await click();
    expect(writeText).toHaveBeenCalledWith(COMMAND);
    expect(screen.getByRole("status").textContent).toContain("Copied");
  });

  it("goes back to its normal label after a moment", async () => {
    mockClipboard(vi.fn().mockResolvedValue(undefined));
    render(<InstallCommandBox command={COMMAND} />);
    await click();
    await act(async () => void (await vi.advanceTimersByTimeAsync(2500)));
    expect(screen.getByRole("status").textContent).toBe("");
  });

  it("tells the person to copy it by hand when the clipboard refuses", async () => {
    mockClipboard(vi.fn().mockRejectedValue(new Error("denied")));
    render(<InstallCommandBox command={COMMAND} />);
    await click();
    expect(screen.getByRole("status").textContent).toContain(
      "Select the text and copy it yourself",
    );
  });

  it("does the same when there is no clipboard at all (an insecure page)", async () => {
    render(<InstallCommandBox command={COMMAND} />);
    await click();
    expect(screen.getByRole("status").textContent).toContain("copy it yourself");
  });

  it("names the copy button with the label it is given", () => {
    render(<InstallCommandBox command={COMMAND} label="Copy run command" />);
    expect(screen.getByRole("button", { name: "Copy run command" })).toBeTruthy();
  });

  it("is a plain button, so it does not submit a form it may sit in", () => {
    render(<InstallCommandBox command={COMMAND} />);
    expect(screen.getByRole("button", { name: "Copy command" }).getAttribute("type")).toBe(
      "button",
    );
  });
});
