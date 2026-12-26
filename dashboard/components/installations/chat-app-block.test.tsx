// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { CHAT_ADMIN_LOGIN, CHAT_PASSWORD_COMMAND } from "@/lib/chat-signin";

import { ChatAppBlock } from "./chat-app-block";

afterEach(cleanup);

describe("ChatAppBlock with an address", () => {
  it("opens the chat in a new tab, safely, with a button that names what it opens", () => {
    render(<ChatAppBlock chatUrl="http://192.168.1.20:30080" />);
    const link = screen.getByRole("link", { name: /^Open chat/ });
    expect(link.getAttribute("href")).toBe("http://192.168.1.20:30080");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
  });

  it("shows the address as copyable text", () => {
    render(<ChatAppBlock chatUrl="http://192.168.1.20:30080" />);
    expect(screen.getByText("http://192.168.1.20:30080").tagName).toBe("CODE");
    expect(screen.getByRole("button", { name: "Copy chat address" })).toBeTruthy();
  });

  it("does not prompt for an address", () => {
    render(<ChatAppBlock chatUrl="http://192.168.1.20:30080" />);
    expect(screen.queryByRole("link", { name: "Add the chat address" })).toBeNull();
  });
});

describe("ChatAppBlock without an address", () => {
  it("says the machine has not reported it, with no button and no form to fill", () => {
    const { container } = render(<ChatAppBlock chatUrl={null} />);
    expect(container.textContent).toMatch(/has not reported its chat address/i);
    expect(screen.queryByRole("link", { name: /^Open chat/ })).toBeNull();
    expect(screen.queryByRole("link", { name: "Add the chat address" })).toBeNull();
    expect(container.querySelector("input, form")).toBeNull();
  });
});

describe("ChatAppBlock sign-in help", () => {
  it.each([["http://192.168.1.20:30080"], [null]])(
    "shows the login and the command (%s)",
    (url) => {
      const { container } = render(<ChatAppBlock chatUrl={url} />);
      expect(screen.getByText(CHAT_ADMIN_LOGIN)).toBeTruthy();
      expect(container.textContent).toContain(CHAT_PASSWORD_COMMAND);
      expect(screen.getByRole("button", { name: "Copy password command" })).toBeTruthy();
      expect(container.textContent).toMatch(/may have been changed in the chat app/);
    },
  );

  it("never asks for, holds or shows a password", () => {
    const { container } = render(<ChatAppBlock chatUrl="http://192.168.1.20:30080" />);
    expect(container.querySelector("input")).toBeNull();
    expect(container.querySelector("form")).toBeNull();
    // The only password words are the ones that send the tester to the machine.
    expect(container.textContent).toMatch(/first password is on the machine/i);
  });
});
