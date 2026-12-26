// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CreateInstallationResult } from "../action-results";

const createInstallation =
  vi.fn<(orgId: string, name: string) => Promise<CreateInstallationResult>>();
vi.mock("../actions", () => ({
  createInstallation: (orgId: string, name: string) => createInstallation(orgId, name),
}));

const checkEnrolled = vi.fn<(id: string) => Promise<boolean>>();
vi.mock("./check-enrolled", () => ({ checkEnrolled: (id: string) => checkEnrolled(id) }));

import { AddInstallation } from "./add-installation";

const ORG = "0b6ac2f4-3b7e-4d7c-8d2c-5a1f0e7b9c11";
const INSTALLATION = "2d8ce4b6-5d9a-4f9e-8f4e-7c3b2a9d1e33";
const URL = "https://dashboard.example.com";
const TOKEN = "enr_" + "Z".repeat(43);
const START = new Date("2026-11-06T12:00:00.000Z").getTime();
const EXPIRES = new Date(START + 24 * 3600 * 1000).toISOString();

const created = (
  overrides: Partial<Extract<CreateInstallationResult, { status: "ok" }>> = {},
): CreateInstallationResult => ({
  status: "ok",
  installationId: INSTALLATION,
  token: TOKEN,
  expiresAt: EXPIRES,
  ...overrides,
});

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(START);
  createInstallation.mockReset();
  checkEnrolled.mockReset();
  checkEnrolled.mockResolvedValue(false);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

async function submit(name = "Server 1") {
  fireEvent.change(screen.getByLabelText("Installation name"), { target: { value: name } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /add installation|adding/i }));
    await vi.advanceTimersByTimeAsync(0);
  });
}

const tick = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

describe("the form", () => {
  it("asks for the installation name", () => {
    render(<AddInstallation organizationId={ORG} dashboardUrl={URL} />);
    const input = screen.getByLabelText("Installation name") as HTMLInputElement;
    expect(input.name).toBe("name");
    expect(screen.getByRole("button", { name: "Add installation" }).getAttribute("type")).toBe(
      "submit",
    );
  });

  it("creates the installation for this organization with the trimmed name", async () => {
    createInstallation.mockResolvedValue(created());
    render(<AddInstallation organizationId={ORG} dashboardUrl={URL} />);
    await submit("  Server 1  ");
    expect(createInstallation).toHaveBeenCalledWith(ORG, "Server 1");
  });

  it.each([
    ["an empty name", ""],
    ["a blank name", "   "],
    ["a name over 80 characters", "x".repeat(81)],
  ])("refuses %s without calling the server", async (_name, value) => {
    render(<AddInstallation organizationId={ORG} dashboardUrl={URL} />);
    await submit(value);
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(createInstallation).not.toHaveBeenCalled();
  });

  it("disables the button while the request runs, so a second click cannot create a second installation", async () => {
    let finish!: (result: CreateInstallationResult) => void;
    createInstallation.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    render(<AddInstallation organizationId={ORG} dashboardUrl={URL} />);
    await submit();
    expect((screen.getByRole("button", { name: "Adding…" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    await act(async () => finish(created()));
  });

  it("shows the server's refusal and keeps what was typed", async () => {
    createInstallation.mockResolvedValue({
      status: "error",
      message: "You are not allowed to do that.",
    });
    render(<AddInstallation organizationId={ORG} dashboardUrl={URL} />);
    await submit("Server 1");
    expect(screen.getByRole("alert").textContent).toBe("You are not allowed to do that.");
    expect((screen.getByLabelText("Installation name") as HTMLInputElement).value).toBe("Server 1");
    expect(screen.queryByText(/agent-token/)).toBeNull();
  });

  it("shows a generic message when the call itself fails", async () => {
    createInstallation.mockRejectedValue(new Error("network"));
    render(<AddInstallation organizationId={ORG} dashboardUrl={URL} />);
    await submit();
    expect(screen.getByRole("alert").textContent).toContain("Something went wrong");
  });
});

describe("after the installation is created", () => {
  async function createOne() {
    createInstallation.mockResolvedValue(created());
    render(<AddInstallation organizationId={ORG} dashboardUrl={URL} />);
    await submit();
  }

  it("shows the install command with the token, and a copy button", async () => {
    await createOne();
    expect(
      screen.getByText(`curl -fsSL ${URL}/install.sh | sudo bash -s -- --agent-token ${TOKEN}`),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Copy command" })).toBeTruthy();
    expect(screen.queryByLabelText("Installation name")).toBeNull();
  });

  it("offers a read-it-first alternative: download, then run", async () => {
    await createOne();
    expect(screen.getByText(`curl -fsSL ${URL}/install.sh -o install.sh`)).toBeTruthy();
    expect(screen.getByText(`sudo bash install.sh --agent-token ${TOKEN}`)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Copy download command" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Copy run command" })).toBeTruthy();
  });

  it("moves focus to the new heading, so a screen reader announces the change of view", async () => {
    await createOne();
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { name: "Run this command on the machine" }),
    );
  });

  it("says what happens to an installation whose command is never run", async () => {
    await createOne();
    expect(screen.getByRole("note").textContent).toMatch(/stays listed as Pending/);
  });

  it("warns that the token is shown only once, and says when it expires", async () => {
    await createOne();
    expect(screen.getByRole("note").textContent).toMatch(/only once/i);
    const time = document.querySelector("time");
    expect(time?.getAttribute("datetime")).toBe(EXPIRES);
    expect(time?.textContent).toMatch(/2026/);
  });

  it("waits for the agent, and asks every 5 seconds", async () => {
    await createOne();
    expect(screen.getByText(/Waiting for the agent/)).toBeTruthy();
    await tick(5000);
    await tick(5000);
    expect(checkEnrolled).toHaveBeenCalledTimes(2);
    expect(checkEnrolled).toHaveBeenCalledWith(INSTALLATION);
  });

  it("says Connected when the agent has enrolled, and takes the spent token off the page", async () => {
    await createOne();
    checkEnrolled.mockResolvedValue(true);
    await tick(5000);
    expect(screen.getByRole("heading", { name: "Connected" })).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Connected" }));
    expect(screen.getByText(/Server 1/)).toBeTruthy();
    expect(document.body.textContent).not.toContain("Z".repeat(43));
    expect(screen.queryByRole("button", { name: "Copy command" })).toBeNull();
    const link = screen.getByRole("link", { name: "View installations" });
    expect(link.getAttribute("href")).toBe("/installations");
  });

  it("says when checking fails, and keeps trying", async () => {
    await createOne();
    checkEnrolled.mockRejectedValue(new Error("offline"));
    await tick(5000);
    expect(screen.getByText(/cannot check right now, and will keep trying/)).toBeTruthy();
    checkEnrolled.mockResolvedValue(true);
    await tick(5000);
    expect(screen.getByRole("heading", { name: "Connected" })).toBeTruthy();
  });

  it("says when the token has expired, and offers to start again", async () => {
    createInstallation.mockResolvedValue(
      created({ expiresAt: new Date(START + 6000).toISOString() }),
    );
    render(<AddInstallation organizationId={ORG} dashboardUrl={URL} />);
    await submit();
    await tick(5000);
    await tick(5000);
    expect(screen.getByText(/has expired/i)).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Token expired" }));
    expect(screen.getByRole("button", { name: "Add another installation" })).toBeTruthy();
    expect(document.body.textContent).not.toContain("Z".repeat(43));
    const calls = checkEnrolled.mock.calls.length;
    await tick(60000);
    expect(checkEnrolled).toHaveBeenCalledTimes(calls);
  });

  it("goes back to an empty form to add another", async () => {
    await createOne();
    checkEnrolled.mockResolvedValue(true);
    await tick(5000);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Add another installation" }));
    });
    const input = screen.getByLabelText("Installation name") as HTMLInputElement;
    expect(input.value).toBe("");
    expect(document.body.textContent).not.toContain("Z".repeat(43));
  });

  it("keeps the token in memory only: not in storage and not in the address", async () => {
    await createOne();
    expect(JSON.stringify({ ...localStorage })).not.toContain("Z".repeat(43));
    expect(JSON.stringify({ ...sessionStorage })).not.toContain("Z".repeat(43));
    expect(window.location.href).not.toContain("Z".repeat(43));
  });
});
