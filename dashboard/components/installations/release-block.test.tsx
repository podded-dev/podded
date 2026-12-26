// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { installationRelease } from "@/lib/installations/release";
import type { Release } from "@/lib/releases";

// The button is a client component that calls a server action; here only its text matters.
vi.mock("@/app/(app)/installations/[id]/update-button", () => ({
  UpdateButton: ({ version }: { version: string }) => <button>Update to {version}</button>,
}));

import { ReleaseBlock } from "./release-block";

afterEach(cleanup);

const CATALOG: Release[] = [
  { version: "0.7.0", notes: ["Pods keep their fingerprint."] },
  { version: "0.6.0", notes: ["Pods reach their role's hosts again."] },
  { version: "0.5.0", notes: ["Self-checks cover workspace mode."] },
];
const NOW = new Date("2026-11-18T10:05:00.000Z");

function show(args: {
  running: string | null;
  offered: string | null;
  target?: string | null;
  targetAt?: string | null;
}) {
  render(
    <ReleaseBlock
      installationId="33333333-3333-4333-8333-333333333333"
      name="Machine 1"
      now={NOW}
      release={installationRelease({
        running: args.running,
        offered: args.offered,
        target: args.target ?? null,
        targetAt: args.targetAt ?? null,
        catalog: CATALOG,
      })}
    />,
  );
}

const block = () => screen.getByRole("region", { name: "Release" });

describe("ReleaseBlock", () => {
  it("shows the version running and the version available", () => {
    show({ running: "0.5.0", offered: "0.7.0" });
    expect(block().textContent).toMatch(/Running[\s\S]*0\.5\.0/);
    expect(block().textContent).toMatch(/Available[\s\S]*0\.7\.0/);
  });

  it("lists what changed in every release between the two", () => {
    show({ running: "0.5.0", offered: "0.7.0" });
    expect(screen.getByText("Pods keep their fingerprint.")).toBeTruthy();
    expect(screen.getByText("Pods reach their role's hosts again.")).toBeTruthy();
    // Not the release the machine already runs.
    expect(screen.queryByText("Self-checks cover workspace mode.")).toBeNull();
  });

  it("offers the update, naming the release it would install", () => {
    show({ running: "0.5.0", offered: "0.7.0" });
    expect(screen.getByRole("button", { name: "Update to 0.7.0" })).toBeTruthy();
  });

  it("offers no update when the machine runs what is available", () => {
    show({ running: "0.7.0", offered: "0.7.0" });
    expect(screen.queryByRole("button")).toBeNull();
    expect(block().textContent).toMatch(/runs the release this dashboard offers/);
  });

  it("says so when the dashboard has no release to offer", () => {
    show({ running: "0.5.0", offered: null });
    expect(screen.queryByRole("button")).toBeNull();
    expect(block().textContent).toMatch(/not configured with a release/);
  });

  it("says when a machine has never reported which release it runs, and still offers the update", () => {
    show({ running: null, offered: "0.7.0" });
    expect(block().textContent).toMatch(/Not reported/);
    expect(screen.getByRole("button", { name: "Update to 0.7.0" })).toBeTruthy();
    // An agent old enough not to report a release never asks for one either: say so, or the
    // button promises something that never happens.
    expect(block().textContent).toMatch(/will not update itself/);
  });

  it("does not warn about a silent agent when the machine has reported a release", () => {
    show({ running: "0.5.0", offered: "0.7.0" });
    expect(block().textContent).not.toMatch(/will not update itself/);
  });

  it("shows an update already requested and not yet applied", () => {
    show({
      running: "0.5.0",
      offered: "0.7.0",
      target: "0.7.0",
      targetAt: "2026-11-18T10:00:00.000Z",
    });
    expect(screen.getByRole("status").textContent).toMatch(/Update to 0\.7\.0 requested 5 min ago/);
  });

  it("shows nothing pending once the machine reports that release", () => {
    show({
      running: "0.7.0",
      offered: "0.7.0",
      target: "0.7.0",
      targetAt: "2026-11-18T10:00:00.000Z",
    });
    expect(screen.queryByRole("status")).toBeNull();
  });
});
