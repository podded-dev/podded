// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import type { DisplayState } from "@/lib/installation-state";

import { StateBadge } from "./state-badge";

afterEach(cleanup);

const STATES: [DisplayState, string][] = [
  ["pending", "Pending"],
  ["connected", "Connected"],
  ["applying", "Applying"],
  ["error", "Error"],
  ["offline", "Offline"],
];

describe("StateBadge", () => {
  it.each(STATES)("says %s in words", (state, label) => {
    render(<StateBadge state={state} />);
    expect(screen.getByText(label)).toBeTruthy();
  });

  it("gives every state its own icon, so colour is never the only signal", () => {
    const icons = STATES.map(([state]) => {
      const { container } = render(<StateBadge state={state} />);
      const svg = container.querySelector("svg");
      expect(svg?.getAttribute("aria-hidden")).toBe("true");
      const markup = svg!.innerHTML;
      cleanup();
      return markup;
    });
    expect(new Set(icons).size).toBe(STATES.length);
  });
});
