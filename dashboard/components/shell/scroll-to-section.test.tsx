// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let pathname = "/installations/0b6ac2f4/keys";
vi.mock("next/navigation", () => ({ usePathname: () => pathname }));

import { ScrollToSection } from "./scroll-to-section";

const scrolledTo: string[] = [];
const page = (sections: string[]) => (
  <main id="main-content">
    <ScrollToSection />
    {sections.map((id) => (
      <section key={id} id={id} />
    ))}
  </main>
);

beforeEach(() => {
  scrolledTo.length = 0;
  Element.prototype.scrollIntoView = function () {
    scrolledTo.push(this.id);
  };
  window.location.hash = "";
});
afterEach(cleanup);

describe("ScrollToSection", () => {
  it("scrolls to the address's section once it streams in, and only once", async () => {
    window.location.hash = "#keys-repositories";
    const { rerender } = render(page([]));
    expect(scrolledTo).toEqual([]);
    await act(async () => rerender(page(["keys-machine-key"])));
    expect(scrolledTo).toEqual([]);
    await act(async () => rerender(page(["keys-machine-key", "keys-repositories"])));
    expect(scrolledTo).toEqual(["keys-repositories"]);
    await act(async () => rerender(page(["keys-machine-key", "keys-repositories", "later"])));
    expect(scrolledTo).toEqual(["keys-repositories"]);
  });

  it("does it again on another page", async () => {
    window.location.hash = "#keys-repositories";
    const { rerender } = render(page(["keys-repositories", "blocked-data"]));
    pathname = "/installations/0b6ac2f4/roles";
    window.location.hash = "#blocked-data";
    await act(async () => rerender(page(["keys-repositories", "blocked-data"])));
    expect(scrolledTo).toEqual(["keys-repositories", "blocked-data"]);
  });

  it("leaves a page opened without a section where it is", () => {
    render(page(["keys-repositories"]));
    expect(scrolledTo).toEqual([]);
  });
});
