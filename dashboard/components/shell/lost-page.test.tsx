// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import ErrorPage from "@/app/error";
import NotFound from "@/app/not-found";

afterEach(cleanup);

describe("NotFound", () => {
  it("says so, and leads back to the installations", () => {
    render(<NotFound />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toMatch(/nothing at this/);
    expect(screen.getByRole("link").getAttribute("href")).toBe("/installations");
  });
});

describe("ErrorPage", () => {
  it("tries again, and gives the reference of the server's log", () => {
    const retry = vi.fn();
    const error = Object.assign(new Error("connection string"), { digest: "123456" });
    render(<ErrorPage error={error} retry={retry} />);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalledOnce();
    expect(screen.getByText("123456")).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/connection string/);
  });

  it("shows no reference when there is none", () => {
    render(<ErrorPage error="thrown as text" retry={() => {}} />);
    expect(screen.queryByText(/Reference/)).toBeNull();
  });
});
