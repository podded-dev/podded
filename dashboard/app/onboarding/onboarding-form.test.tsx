// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { OnboardingState } from "./state";

const action = vi.fn<(prev: OnboardingState, data: FormData) => Promise<OnboardingState>>();
vi.mock("./actions", () => ({
  createOrganization: (prev: OnboardingState, data: FormData) => action(prev, data),
}));

import { OnboardingForm } from "./onboarding-form";

beforeEach(() => action.mockReset());
afterEach(cleanup);

async function submit() {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /create organization|creating/i }));
  });
}

describe("OnboardingForm", () => {
  it("has a labelled name field and a submit button", () => {
    render(<OnboardingForm />);
    const input = screen.getByLabelText("Organization name") as HTMLInputElement;
    expect(input.name).toBe("name");
    expect(input.getAttribute("autocomplete")).toBe("organization");
    expect(screen.getByRole("button", { name: "Create organization" }).getAttribute("type")).toBe(
      "submit",
    );
  });

  it("disables the button while the request runs, so a second click cannot send a second one", async () => {
    let finish!: (state: OnboardingState) => void;
    action.mockReturnValue(new Promise<OnboardingState>((resolve) => (finish = resolve)));
    render(<OnboardingForm />);

    await submit();
    const button = screen.getByRole("button", { name: "Creating…" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
    expect(action).toHaveBeenCalledOnce();

    await act(async () => finish({ status: "idle" }));
  });

  it("shows the field error, links it to the field and keeps what was typed", async () => {
    action.mockResolvedValue({
      status: "error",
      fieldErrors: { name: ["Use at least 2 characters."] },
      values: { name: "x" },
    });
    render(<OnboardingForm />);
    await submit();

    const input = screen.getByLabelText("Organization name") as HTMLInputElement;
    expect(input.value).toBe("x");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    const message = screen.getByText("Use at least 2 characters.");
    expect(message.getAttribute("role")).toBe("alert");
    expect(input.getAttribute("aria-describedby")).toContain(message.id);
  });

  it("announces a message about the whole form", async () => {
    action.mockResolvedValue({ status: "error", message: "Something went wrong on our side." });
    render(<OnboardingForm />);
    await submit();
    expect(screen.getByRole("alert").textContent).toBe("Something went wrong on our side.");
  });
});
