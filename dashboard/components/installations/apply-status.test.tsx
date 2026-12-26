// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { STORED_INSTALLATION_STATES } from "@/lib/installation-state";

import { ApplyStatus, describeApplyStatus, type ApplyStatusProps } from "./apply-status";

afterEach(cleanup);

const props = (overrides: Partial<ApplyStatusProps>): ApplyStatusProps => ({
  desiredVersion: 5,
  appliedVersion: 4,
  state: "connected",
  error: null,
  ...overrides,
});

type Row = [name: string, overrides: Partial<ApplyStatusProps>, kind: string, text: string];

// One table, used for the pure function and for what is rendered.
const ROWS: Row[] = [
  // up to date
  [
    "applied equals desired",
    { desiredVersion: 4, appliedVersion: 4, state: "ok" },
    "up-to-date",
    "Up to date (v4)",
  ],
  [
    "applied equals desired, state connected",
    { desiredVersion: 4, appliedVersion: 4, state: "connected" },
    "up-to-date",
    "Up to date (v4)",
  ],
  [
    "first version applied",
    { desiredVersion: 1, appliedVersion: 1, state: "ok" },
    "up-to-date",
    "Up to date (v1)",
  ],
  [
    "applied ahead of what was saved (should not happen)",
    { desiredVersion: 5, appliedVersion: 6, state: "ok" },
    "up-to-date",
    "Up to date (v6)",
  ],

  // waiting for the agent to pick up a newer version
  [
    "a newer version is waiting",
    { desiredVersion: 5, appliedVersion: 4, state: "ok" },
    "pending",
    "Version 5 pending",
  ],
  [
    "nothing applied yet",
    { desiredVersion: 5, appliedVersion: null, state: "connected" },
    "pending",
    "Version 5 pending",
  ],
  [
    "installation not enrolled yet",
    { desiredVersion: 1, appliedVersion: null, state: "pending" },
    "pending",
    "Version 1 pending",
  ],

  // the agent is applying it right now
  [
    "applying a newer version",
    { desiredVersion: 5, appliedVersion: 4, state: "applying" },
    "applying",
    "Applying version 5",
  ],
  [
    "applying the first version",
    { desiredVersion: 1, appliedVersion: null, state: "applying" },
    "applying",
    "Applying version 1",
  ],
  [
    "applying with no known version",
    { desiredVersion: null, appliedVersion: null, state: "applying" },
    "applying",
    "Applying settings",
  ],

  // it failed
  [
    "failed with an error code",
    { state: "error", error: { code: "model_download_failed", message: "disk full" } },
    "failed",
    "Failed: model_download_failed",
  ],
  [
    "failed although applied equals desired",
    { desiredVersion: 4, appliedVersion: 4, state: "error", error: { code: "x" } },
    "failed",
    "Failed: x",
  ],
  ["failed without details", { state: "error", error: null }, "failed", "Failed"],

  // gone silent: only how far behind it is, never stale "applying" or "failed"
  [
    "offline and behind",
    { desiredVersion: 5, appliedVersion: 4, state: "offline" },
    "pending",
    "Version 5 pending",
  ],
  [
    "offline and up to date",
    { desiredVersion: 4, appliedVersion: 4, state: "offline" },
    "up-to-date",
    "Up to date (v4)",
  ],
  [
    "offline with an old error still attached",
    { desiredVersion: 5, appliedVersion: 4, state: "offline", error: { code: "stale" } },
    "pending",
    "Version 5 pending",
  ],

  // nothing to apply
  [
    "no settings saved yet",
    { desiredVersion: null, appliedVersion: null, state: "connected" },
    "none",
    "No settings saved yet",
  ],
];

describe("describeApplyStatus", () => {
  it.each(ROWS)("%s", (_name, overrides, kind, text) => {
    expect(describeApplyStatus(props(overrides))).toMatchObject({ kind, text });
  });

  it("ignores an old error once the state is no longer error", () => {
    const status = describeApplyStatus(
      props({ desiredVersion: 5, appliedVersion: 5, state: "ok", error: { code: "stale" } }),
    );
    expect(status).toMatchObject({ kind: "up-to-date", text: "Up to date (v5)" });
  });

  // Every combination of the four props, checked against rules written out separately from the
  // implementation (as a decision table rather than as code that mirrors it).
  describe("every combination of desired, applied, state and error", () => {
    const desiredVersions = [null, 1, 5];
    const appliedVersions = [null, 1, 4, 5, 7];
    const states = [...STORED_INSTALLATION_STATES, "offline"] as const;
    const errors = [null, { code: "boom" }, { code: "boom", message: "details" }];

    function expectedKind(p: ApplyStatusProps): string {
      if (p.state === "error") return "failed";
      if (p.state === "applying") return "applying";
      if (p.desiredVersion === null) return "none";
      const ahead = p.appliedVersion !== null && p.appliedVersion >= p.desiredVersion;
      return ahead ? "up-to-date" : "pending";
    }

    const combinations = desiredVersions.flatMap((desiredVersion) =>
      appliedVersions.flatMap((appliedVersion) =>
        states.flatMap((state) =>
          errors.map((error) => ({ desiredVersion, appliedVersion, state, error })),
        ),
      ),
    );

    it("covers 3 x 5 x 6 x 3 = 270 combinations", () => {
      expect(combinations).toHaveLength(270);
    });

    it("gives every combination the status the decision table says, with some text", () => {
      for (const combination of combinations) {
        const status = describeApplyStatus(combination);
        expect(status.kind, JSON.stringify(combination)).toBe(expectedKind(combination));
        expect(status.text.length, JSON.stringify(combination)).toBeGreaterThan(0);
        // only a failure may carry the agent's message
        expect(status.errorMessage !== undefined, JSON.stringify(combination)).toBe(
          status.kind === "failed" && combination.error?.message !== undefined,
        );
      }
    });

    it("renders every combination without error, one status element each", () => {
      for (const combination of combinations) {
        const { container, unmount } = render(<ApplyStatus {...combination} />);
        expect(
          container.querySelectorAll("[data-status]"),
          JSON.stringify(combination),
        ).toHaveLength(1);
        unmount();
      }
    });
  });
});

describe("ApplyStatus", () => {
  function renderStatus(overrides: Partial<ApplyStatusProps>) {
    const { container } = render(<ApplyStatus {...props(overrides)} />);
    return container.firstElementChild as HTMLElement;
  }

  it.each(ROWS)("shows the text for: %s", (_name, overrides, kind, text) => {
    const element = renderStatus(overrides);
    expect(element.getAttribute("data-status")).toBe(kind);
    // The visible label; a failure's message, when there is one, is extra hidden text after it.
    expect(element.children[1].textContent).toBe(text);
  });

  it("gives every status its own icon, so the difference is not colour alone", () => {
    const icons = [
      renderStatus({ desiredVersion: 4, appliedVersion: 4, state: "ok" }),
      renderStatus({ desiredVersion: 5, appliedVersion: 4, state: "ok" }),
      renderStatus({ desiredVersion: 5, appliedVersion: 4, state: "applying" }),
      renderStatus({ state: "error", error: { code: "x" } }),
      renderStatus({ desiredVersion: null, appliedVersion: null, state: "connected" }),
    ].map((element) => {
      const svg = element.querySelector("svg");
      expect(svg, element.textContent ?? "").not.toBeNull();
      expect(svg!.getAttribute("aria-hidden")).toBe("true"); // the text says it; the icon is decoration
      return svg!.innerHTML;
    });
    expect(new Set(icons).size).toBe(5);
  });

  it("spins the applying icon, but only for people who have not asked for less motion", () => {
    const svg = renderStatus({ state: "applying" }).querySelector("svg")!;
    expect(svg.getAttribute("class")).toContain("motion-safe:animate-spin");
    const idle = renderStatus({ desiredVersion: 4, appliedVersion: 4, state: "ok" }).querySelector(
      "svg",
    )!;
    expect(idle.getAttribute("class")).not.toContain("animate-spin");
  });

  it("keeps a failure's text neutral and puts the red on the icon and border", () => {
    const element = renderStatus({ state: "error", error: { code: "x" } });
    expect(element.getAttribute("class")).toContain("text-foreground");
    expect(element.getAttribute("class")).not.toMatch(/(^|\s)text-destructive/);
    expect(element.querySelector("svg")!.getAttribute("class")).toContain("text-destructive");
  });

  describe("the agent's message", () => {
    const failed = {
      state: "error",
      error: { code: "model_download_failed", message: "disk full" },
    } as const;

    it("is on hover for sighted mouse users", () => {
      expect(renderStatus(failed).getAttribute("title")).toBe("disk full");
    });

    it("is hidden text for screen readers, so it does not depend on hovering", () => {
      const element = renderStatus(failed);
      const hidden = element.querySelector(".sr-only");
      expect(hidden?.textContent).toBe(". disk full");
      expect(element.children[1].textContent).toBe("Failed: model_download_failed");
    });

    it("is absent when the agent sent none", () => {
      const element = renderStatus({ state: "error", error: { code: "x" } });
      expect(element.getAttribute("title")).toBeNull();
      expect(element.querySelector(".sr-only")).toBeNull();
    });
  });

  it("renders the agent's text as plain text, never as markup", () => {
    const element = renderStatus({
      state: "error",
      error: { code: "<img src=x onerror=alert(1)>", message: "<script>alert(1)</script>" },
    });
    expect(element.querySelector("img, script")).toBeNull();
    expect(element.textContent).toContain("<img src=x onerror=alert(1)>");
  });
});
