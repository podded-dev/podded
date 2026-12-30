// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { FormState } from "@/app/(auth)/form-state";

let providers: string[];
let role: "owner" | "admin";
vi.mock("@/lib/supabase/require-user", () => ({
  requireUser: async () => ({
    id: "user",
    email: "ana@acme.test",
    identities: providers.map((provider) => ({ provider })),
  }),
}));
vi.mock("@/lib/server/membership", () => ({
  requireMembership: async () => ({ organizationId: "org", organizationName: "Acme", role }),
}));

const actions = {
  changePassword: vi.fn<(previous: FormState, data: FormData) => Promise<FormState>>(),
  sendPasswordLink: vi.fn<() => Promise<FormState>>(),
  logOutOtherDevices: vi.fn<() => Promise<FormState>>(),
};
vi.mock("./actions", () => ({
  changePassword: (previous: FormState, data: FormData) => actions.changePassword(previous, data),
  sendPasswordLink: () => actions.sendPasswordLink(),
  logOutOtherDevices: () => actions.logOutOtherDevices(),
}));

import AccountPage from "./page";

/** Renders what the page streams in: the async content inside its Suspense boundary. */
async function renderPage() {
  const page = AccountPage() as ReactElement<{
    children: [
      ReactElement,
      ReactElement<{ children: ReactElement<object, () => Promise<ReactElement>> }>,
    ];
  }>;
  render(await page.props.children[1].props.children.type());
}

const button = (name: string) => screen.getByRole("button", { name });
async function click(element: HTMLElement) {
  await act(async () => {
    fireEvent.click(element);
  });
}

beforeEach(() => {
  providers = ["email"];
  role = "owner";
  Object.values(actions).forEach((fn) => fn.mockReset());
});
afterEach(cleanup);

describe("the account page", () => {
  it("says who you are, and where to write about the rest", async () => {
    role = "admin";
    await renderPage();
    for (const value of ["ana@acme.test", "Acme", "Admin"])
      expect(screen.getByText(value)).toBeTruthy();
    expect(screen.getByRole("link", { name: "hello@podded.dev" }).getAttribute("href")).toBe(
      "mailto:hello@podded.dev",
    );
  });

  it.each([
    ["a password", ["email"], "Change password", "Not connected"],
    ["Google", ["google"], "Email me a link", "Connected"],
    ["both", ["email", "google"], "Change password", "Connected"],
  ])("fits someone who signs in with %s", async (_what, given, action, google) => {
    providers = given;
    await renderPage();
    expect(button(action)).toBeTruthy();
    expect(screen.getByText(google)).toBeTruthy();
    expect(screen.queryAllByRole("button", { name: /Change password|Email me/ })).toHaveLength(1);
  });
});

describe("changing the password", () => {
  it("opens in place on the first field, and gives focus back when cancelled", async () => {
    await renderPage();
    await click(button("Change password"));
    expect(document.activeElement).toBe(screen.getByLabelText("Current password"));
    await click(button("Cancel"));
    expect(screen.queryByLabelText("Current password")).toBeNull();
    expect(document.activeElement).toBe(button("Change password"));
  });

  it("keeps the form open on an error, next to its field", async () => {
    actions.changePassword.mockResolvedValue({
      status: "error",
      fieldErrors: { currentPassword: ["That is not your current password."] },
    });
    await renderPage();
    await click(button("Change password"));
    await click(button("Change password")); // now the form's own
    expect(screen.getByLabelText("Current password").getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByRole("alert").textContent).toBe("That is not your current password.");
  });

  it("closes the form and says so once changed, until it is opened again", async () => {
    actions.changePassword.mockResolvedValue({ status: "success", message: "Password changed." });
    await renderPage();
    await click(button("Change password"));
    await click(button("Change password"));
    expect(screen.queryByLabelText("Current password")).toBeNull();
    expect(screen.getByRole("status").textContent).toBe("Password changed.");
    await click(button("Change password"));
    expect(screen.queryByRole("status")).toBeNull();
  });
});

describe("the other buttons", () => {
  it("say what happened", async () => {
    providers = ["google"];
    actions.sendPasswordLink.mockResolvedValue({ status: "success", message: "Check your inbox." });
    actions.logOutOtherDevices.mockResolvedValue({ status: "error", message: "Try again." });
    await renderPage();
    await click(button("Email me a link"));
    expect(screen.getByRole("status").textContent).toBe("Check your inbox.");
    await click(button("Log out other devices"));
    expect(screen.getByRole("alert").textContent).toBe("Try again.");
  });
});
