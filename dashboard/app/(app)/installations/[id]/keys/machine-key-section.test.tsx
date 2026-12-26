// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("./actions", () => ({ confirmKey: vi.fn(), dismissKey: vi.fn() }));

import type { MachineKeyState } from "@/lib/installations/machine-key";

import { MACHINE_KEY_COMMAND } from "./agent-commands";
import { MachineKeySection } from "./machine-key-section";

afterEach(cleanup);

const INSTALLATION = "2d8ce4b6-5d9a-4f9e-8f4e-7c3b2a9d1e33";
const ONE = {
  recipient: "age17skzq8ksmgm688agygthln8657rsne7m3cn8dau4gmnaxy4ytuzq6mvg9a",
  fingerprint: "1621 f426 e5da ea78 8939 9243 1d76 9033",
};
const TWO = {
  recipient: "age1vgeer9f7gneyklx8hwhxrq3fxurcg5zhm4nzxrvt6ct54xdhy55sjjyp0x",
  fingerprint: "54fa 1757 4a45 eec0 713a ade2 33ce e992",
};
const THREE = {
  recipient: "age1lfs6vna3qn7kyyj6436nqpf3l2qvd3c05dhn6tcuaqhz6q0cm4vsrvw9cy",
  fingerprint: "6af8 bc86 2f94 269f a88a 826f 4d0f 9772",
};
const AT = "2026-12-17T09:05:00.000Z";
const CONFIRMED = { ...ONE, at: AT, by: "ana@example.com" };

/** A machine that reported keys: nothing unusual unless `overrides` says so. */
const reported = (
  overrides: Partial<Extract<MachineKeyState, { status: "reported" }>> = {},
): MachineKeyState => ({
  status: "reported",
  confirmed: null,
  pending: [],
  alternating: false,
  lastReportHadNoKey: false,
  ...overrides,
});

function show(state: MachineKeyState, canManage = true) {
  render(<MachineKeySection installationId={INSTALLATION} state={state} canManage={canManage} />);
}

const section = () => screen.getByRole("region", { name: "Machine key" });
const buttons = () =>
  within(section())
    .queryAllByRole("button")
    .map((button) => button.textContent)
    .filter((text) => !text?.startsWith("Copy"));

describe("MachineKeySection", () => {
  it("says only a confirmed key is ever used to seal secrets", () => {
    show({ status: "waiting" });
    expect(section().textContent).toContain(
      "Only a confirmed key is ever used to seal secrets for this machine.",
    );
  });

  it("waits for a machine that has not reported yet, with nothing to decide", () => {
    show({ status: "waiting" });
    expect(section().textContent).toMatch(/The machine has not reported yet/);
    expect(buttons()).toEqual([]);
  });

  it("asks to update a machine whose agent reports no key, and says where to look if it is up to date", () => {
    show({ status: "not-reported" });
    expect(
      within(section()).getByRole("link", { name: "Update the machine" }).getAttribute("href"),
    ).toBe(`/installations/${INSTALLATION}`);
    expect(section().textContent).toMatch(/to store keys safely/);
    expect(within(section()).getByText("journalctl -u private-ai-agent").tagName).toBe("CODE");
    expect(buttons()).toEqual([]);
  });

  it("shows the first key, how to compare it with the machine's, and both decisions", () => {
    show(reported({ pending: [{ ...ONE, reportedAt: AT }] }));
    const card = within(section()).getByRole("group", { name: /^Machine key/ });
    expect(within(card).getByText(ONE.fingerprint).tagName).toBe("CODE");
    expect(within(card).getByText("Not confirmed")).toBeTruthy();
    expect(
      within(section()).getByRole("button", {
        name: "Copy the command that shows the machine key",
      }),
    ).toBeTruthy();
    expect(section().textContent).toContain(MACHINE_KEY_COMMAND);
    expect(section().textContent).toMatch(/end of the install output/);
    expect(section().textContent).toMatch(/every group/);
    expect(
      within(card)
        .queryAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual(["Confirm this key", "Not this machine's key"]);
  });

  it("offers the decisions only to someone who may manage the installation", () => {
    show(reported({ pending: [{ ...ONE, reportedAt: AT }] }), false);
    expect(buttons()).toEqual([]);
    expect(section().textContent).toMatch(/An owner or admin decides about it/);
  });

  it("says who confirmed the key and when, with nothing to decide", () => {
    show(reported({ confirmed: CONFIRMED }));
    const card = within(section()).getByRole("group", { name: /^Machine key/ });
    expect(within(card).getByText(ONE.fingerprint).tagName).toBe("CODE");
    expect(within(card).getByText("Confirmed")).toBeTruthy();
    expect(card.textContent).toMatch(/Confirmed by ana@example\.com on .*2026/);
    expect(buttons()).toEqual([]);
  });

  it("says when a key was confirmed by someone it cannot name", () => {
    show(reported({ confirmed: { ...CONFIRMED, by: null } }));
    expect(section().textContent).toMatch(/Confirmed on .*2026/);
    expect(section().textContent).not.toMatch(/Confirmed by/);
  });

  describe("a different key reported later", () => {
    const state = reported({ confirmed: CONFIRMED, pending: [{ ...TWO, reportedAt: AT }] });

    it("is shown next to the confirmed key, marked as not confirmed and not used", () => {
      show(state);
      const confirmed = within(section()).getByRole("group", { name: /^Confirmed key/ });
      const fresh = within(section()).getByRole("group", { name: /^New key/ });
      expect(within(confirmed).getByText(ONE.fingerprint)).toBeTruthy();
      expect(within(fresh).getByText(TWO.fingerprint)).toBeTruthy();
      expect(within(fresh).getByText("New key, not confirmed")).toBeTruthy();
      expect(section().textContent).toMatch(/not used until you confirm it/);
    });

    it("says why a key changes and what to check before confirming it", () => {
      show(state);
      const text = section().textContent ?? "";
      expect(text).toMatch(/reinstalled/);
      expect(text).toMatch(/\/etc\/private-ai/);
      expect(text).toMatch(/stole the machine's agent key/);
      expect(text).toContain(MACHINE_KEY_COMMAND);
      expect(text).toMatch(
        /only if it prints the new fingerprint and you know why the key changed/,
      );
      expect(text).toMatch(/Revoke access/);
      expect(text).toMatch(/add the machine again as a new installation/);
    });

    it("offers both decisions on the new key only", () => {
      show(state);
      const confirmed = within(section()).getByRole("group", { name: /^Confirmed key/ });
      const fresh = within(section()).getByRole("group", { name: /^New key/ });
      expect(within(confirmed).queryAllByRole("button")).toEqual([]);
      expect(
        within(fresh)
          .queryAllByRole("button")
          .map((button) => button.textContent),
      ).toEqual(["Confirm the new key", "Not this machine's key"]);
    });

    it("lists each key waiting for a decision, each with its own decisions", () => {
      show(
        reported({
          confirmed: CONFIRMED,
          pending: [
            { ...THREE, reportedAt: AT },
            { ...TWO, reportedAt: AT },
          ],
        }),
      );
      const fresh = within(section()).getAllByRole("group", { name: /^New key/ });
      expect(fresh.map((card) => card.querySelector("code")?.textContent)).toEqual([
        THREE.fingerprint,
        TWO.fingerprint,
      ]);
      for (const card of fresh) expect(within(card).getAllByRole("button")).toHaveLength(2);
    });
  });

  it("warns first, and loudly, when two keys are reported one after the other", () => {
    show(
      reported({ confirmed: CONFIRMED, pending: [{ ...TWO, reportedAt: AT }], alternating: true }),
    );
    const alert = within(section()).getByRole("alert");
    const text = alert.textContent ?? "";
    expect(text).toMatch(/Two machine keys are being reported one after the other/);
    expect(text).toMatch(/someone else holds this machine's agent key/);
    expect(text).toMatch(/machine-key/);
    expect(text).toMatch(/dismiss the one that is not your machine's/i);
    expect(text).toMatch(/Revoke access/);
    expect(text).toMatch(/add the machine again as a new installation/);
    // First thing after the section's own heading and introduction.
    const cards = within(section()).getAllByRole("group");
    expect(
      alert.compareDocumentPosition(cards[0]!) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("says when the machine's last report carried no key", () => {
    show(reported({ confirmed: CONFIRMED, lastReportHadNoKey: true }));
    const text = section().textContent ?? "";
    expect(text).toMatch(/last report carried no machine key/);
    expect(within(section()).getByText("age --version").tagName).toBe("CODE");
    expect(within(section()).getByText("journalctl -u private-ai-agent").tagName).toBe("CODE");
  });

  it("says when no key is confirmed or waiting because every one was dismissed", () => {
    show(reported());
    expect(section().textContent).toMatch(/every key it reported was dismissed/);
    expect(buttons()).toEqual([]);
  });
});
