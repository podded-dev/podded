// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const refresh = vi.fn();
const router = { refresh }; // The same one on every render, like Next's.
vi.mock("next/navigation", () => ({ useRouter: () => router }));

import type { NavInstallation } from "@/lib/installations/nav-installation";

import { MenuInStep, MenuInstallations } from "./menu-in-step";

const counts = (problems: number) => ({ problems, blockedHosts: 0, keys: 0 });
const paris = (problems: number): NavInstallation => ({
  id: "0b6ac2f4",
  name: "paris-01",
  mode: "workspaces",
  archived: false,
  attention: counts(problems),
});
const page = (inMenu: NavInstallation[], onPage: Record<string, number>) => (
  <MenuInstallations value={inMenu}>
    <MenuInStep
      attention={Object.fromEntries(Object.entries(onPage).map(([id, n]) => [id, counts(n)]))}
    />
  </MenuInstallations>
);

beforeEach(() => refresh.mockClear());
afterEach(cleanup);

describe("MenuInStep", () => {
  it("does nothing while the menu shows the page's numbers", () => {
    render(page([paris(2)], { "0b6ac2f4": 2 }));
    expect(refresh).not.toHaveBeenCalled();
  });

  it("asks for the menu again, once, when the page was loaded with newer numbers", () => {
    const { rerender } = render(page([paris(2)], { "0b6ac2f4": 3 }));
    expect(refresh).toHaveBeenCalledOnce();
    // Rendered again before the new menu arrives: it is already on its way.
    rerender(page([paris(2)], { "0b6ac2f4": 3 }));
    expect(refresh).toHaveBeenCalledOnce();
    rerender(page([paris(3)], { "0b6ac2f4": 3 }));
    expect(refresh).toHaveBeenCalledOnce();
  });

  it("says nothing of an installation the menu does not have", () => {
    render(page([paris(2)], { "0b6ac2f4": 2, "1c7bd3a5": 1 }));
    expect(refresh).not.toHaveBeenCalled();
  });
});
