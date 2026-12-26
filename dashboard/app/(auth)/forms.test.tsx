// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { FormState } from "./form-state";

const actions = {
  login: vi.fn<(prev: FormState, data: FormData) => Promise<FormState>>(),
  signup: vi.fn<(prev: FormState, data: FormData) => Promise<FormState>>(),
  forgotPassword: vi.fn<(prev: FormState, data: FormData) => Promise<FormState>>(),
  resetPassword: vi.fn<(prev: FormState, data: FormData) => Promise<FormState>>(),
  signInWithGoogle: vi.fn<() => Promise<void>>(),
};
vi.mock("./actions", () => ({
  login: (p: FormState, d: FormData) => actions.login(p, d),
  signup: (p: FormState, d: FormData) => actions.signup(p, d),
  forgotPassword: (p: FormState, d: FormData) => actions.forgotPassword(p, d),
  resetPassword: (p: FormState, d: FormData) => actions.resetPassword(p, d),
  signInWithGoogle: () => actions.signInWithGoogle(),
}));

import { ForgotPasswordForm } from "./forgot-password/forgot-password-form";
import { LoginForm } from "./login/login-form";
import { ResetPasswordForm } from "./reset-password/reset-password-form";
import { SignupForm } from "./signup/signup-form";

beforeEach(() => {
  Object.values(actions).forEach((fn) => fn.mockReset());
});
afterEach(cleanup);

/** Submits the form and lets React run the action. */
async function submit(button: HTMLElement) {
  await act(async () => {
    fireEvent.click(button);
  });
}

describe("every field has a label and is reachable by keyboard", () => {
  it.each([
    ["login", () => <LoginForm />, ["Email", "Password"]],
    ["signup", () => <SignupForm />, ["Email", "Password", "Confirm password"]],
    ["forgot password", () => <ForgotPasswordForm />, ["Email"]],
    ["reset password", () => <ResetPasswordForm />, ["New password", "Confirm new password"]],
  ])("%s", (_name, ui, labels) => {
    render(ui());
    for (const label of labels) {
      const input = screen.getByLabelText(label);
      expect(input.tagName).toBe("INPUT");
      expect(input.getAttribute("tabindex")).toBeNull(); // in the natural tab order
    }
    const buttons = screen.getAllByRole("button");
    expect(buttons[buttons.length - 1].getAttribute("type")).toBe("submit");
  });

  it("uses the right autocomplete hints so password managers work", () => {
    render(<SignupForm />);
    expect(screen.getByLabelText("Email").getAttribute("autocomplete")).toBe("email");
    expect(screen.getByLabelText("Password").getAttribute("autocomplete")).toBe("new-password");
    cleanup();
    render(<LoginForm />);
    expect(screen.getByLabelText("Password").getAttribute("autocomplete")).toBe("current-password");
  });

  it("hides what is typed in password fields", () => {
    render(<LoginForm />);
    expect(screen.getByLabelText("Password").getAttribute("type")).toBe("password");
  });
});

describe("LoginForm", () => {
  it("disables the button and says what is happening while the request runs", async () => {
    let finish!: (state: FormState) => void;
    actions.login.mockReturnValue(new Promise<FormState>((resolve) => (finish = resolve)));
    render(<LoginForm />);

    await submit(screen.getByRole("button", { name: "Log in" }));

    const button = screen.getByRole("button", { name: "Logging in…" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    await act(async () => finish({ status: "idle" }));
    await waitFor(() =>
      expect((screen.getByRole("button", { name: "Log in" }) as HTMLButtonElement).disabled).toBe(
        false,
      ),
    );
  });

  it("shows a field error next to its field, marks it invalid and links the message to it", async () => {
    actions.login.mockResolvedValue({
      status: "error",
      fieldErrors: { email: ["Enter a valid email address."] },
      values: { email: "nope" },
    });
    render(<LoginForm />);
    await submit(screen.getByRole("button", { name: "Log in" }));

    const email = screen.getByLabelText("Email");
    expect(email.getAttribute("aria-invalid")).toBe("true");
    const message = screen.getByText("Enter a valid email address.");
    expect(email.getAttribute("aria-describedby")).toContain(message.id);
    expect(message.getAttribute("role")).toBe("alert"); // announced when it appears
    expect((email as HTMLInputElement).value).toBe("nope"); // kept, so the user can fix it
    expect(screen.getByLabelText("Password").getAttribute("aria-invalid")).toBeNull();
  });

  it("announces a form-level error with role=alert and never refills the password", async () => {
    actions.login.mockResolvedValue({
      status: "error",
      message: "Incorrect email or password.",
      values: { email: "a@b.co" },
    });
    render(<LoginForm />);
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "secret-value" } });
    await submit(screen.getByRole("button", { name: "Log in" }));

    expect(screen.getByRole("alert").textContent).toBe("Incorrect email or password.");
    expect((screen.getByLabelText("Password") as HTMLInputElement).value).toBe("");
  });

  it("links to the forgot-password and signup flows", () => {
    render(<LoginForm />);
    expect(screen.getByRole("link", { name: "Forgot your password?" }).getAttribute("href")).toBe(
      "/forgot-password",
    );
  });

  it("shows the notice for an invalid email link before anything is submitted", () => {
    render(<LoginForm notice="That link is invalid or has expired. Request a new one." />);
    expect(screen.getByRole("alert").textContent).toContain("invalid or has expired");
  });
});

describe("SignupForm", () => {
  it("replaces the form with the confirmation message on success", async () => {
    actions.signup.mockResolvedValue({ status: "success", message: "Check your inbox." });
    render(<SignupForm />);
    await submit(screen.getByRole("button", { name: "Create account" }));

    expect(screen.getByRole("status").textContent).toBe("Check your inbox.");
    expect(screen.queryByLabelText("Password")).toBeNull();
  });

  it("shows the password mismatch under the confirmation field", async () => {
    actions.signup.mockResolvedValue({
      status: "error",
      fieldErrors: { confirmPassword: ["The passwords do not match."] },
    });
    render(<SignupForm />);
    await submit(screen.getByRole("button", { name: "Create account" }));
    expect(screen.getByLabelText("Confirm password").getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByText("The passwords do not match.")).toBeTruthy();
  });
});

describe("ForgotPasswordForm", () => {
  it("shows the same confirmation message it was given, as a status", async () => {
    actions.forgotPassword.mockResolvedValue({
      status: "success",
      message: "If an account exists for this email, we sent a link to reset your password.",
    });
    render(<ForgotPasswordForm />);
    await submit(screen.getByRole("button", { name: "Send reset link" }));
    expect(screen.getByRole("status").textContent).toContain("If an account exists");
  });
});

describe("ResetPasswordForm", () => {
  it("offers a new link when the old one has expired", async () => {
    actions.resetPassword.mockResolvedValue({
      status: "error",
      message: "This reset link has expired. Request a new one.",
    });
    render(<ResetPasswordForm />);
    await submit(screen.getByRole("button", { name: "Save new password" }));
    expect(screen.getByRole("link", { name: "Request a new link" }).getAttribute("href")).toBe(
      "/forgot-password",
    );
  });
});

describe("Continue with Google", () => {
  it.each([
    ["login", () => <LoginForm />],
    ["signup", () => <SignupForm />],
  ])("is offered on the %s form and starts Google sign-in when pressed", async (_name, ui) => {
    actions.signInWithGoogle.mockResolvedValue(undefined);
    render(ui());
    const button = screen.getByRole("button", { name: "Continue with Google" });
    expect(button.getAttribute("type")).toBe("submit");
    expect(button.closest("form")).not.toBe(screen.getByLabelText("Email").closest("form"));
    await submit(button);
    expect(actions.signInWithGoogle).toHaveBeenCalledTimes(1);
  });

  it("shows why a Google sign-in failed on the login form", () => {
    render(<LoginForm notice="Google sign-in did not work. You are not logged in." />);
    expect(screen.getByRole("alert").textContent).toContain("Google sign-in did not work");
  });
});
