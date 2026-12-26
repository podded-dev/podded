// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("./actions", () => ({ saveSealedProviderKey: vi.fn(), removeProviderKey: vi.fn() }));

import type { ProviderKeyStatus, ProviderKeyView } from "@/lib/installations/provider-key";

import { ProviderKeySection } from "./provider-key-section";

afterEach(cleanup);

const INSTALLATION = "0b8f6a3e-2c1d-4f7a-9e55-3d2a1c4b6e70";

const setOnMachine = (
  overrides: Partial<Extract<ProviderKeyStatus, { status: "set-on-machine" }>> = {},
): ProviderKeyView => ({
  status: {
    status: "set-on-machine",
    destinationChanged: false,
    gatewayHost: "api.together.xyz",
    ignoredVersion: null,
    ...overrides,
  },
  sealing: { blocked: "set-on-machine" },
});

/** The section for an owner or admin; `removable` when a key saved here could be taken off. */
const show = (view: ProviderKeyView, removable = false) =>
  render(
    <ProviderKeySection
      installationId={INSTALLATION}
      view={view}
      removable={removable}
      canManage
    />,
  );

describe("ProviderKeySection: a key set on the machine (#289)", () => {
  it("says so and offers no enter or replace, only how to change it on the machine", () => {
    show(setOnMachine());
    expect(screen.getByRole("status").textContent).toContain("Set on the machine.");
    expect(document.querySelector("input")).toBeNull(); // the key's field is a password input
    expect(screen.queryByRole("button")).toBeNull();
    const text = document.body.textContent ?? "";
    expect(text).toContain("secret set provider_key gateway --destination api.together.xyz");
    expect(text).toContain("secret remove provider_key gateway");
  });

  it("says a key saved here is not used while the machine's is set", () => {
    show(setOnMachine({ ignoredVersion: 3 }));
    expect(screen.getByRole("status").textContent).toContain("version 3");
  });

  it("offers to remove only the key saved here, which leaves the machine's in place", () => {
    show(setOnMachine({ ignoredVersion: 3 }), true);
    expect(document.querySelector("input")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Remove the key saved here" }));
    expect(screen.getByRole("alertdialog").textContent).toContain(
      "The key set on the machine stays",
    );
  });

  it("says when it was set for another host than the gateway's address", () => {
    show(setOnMachine({ destinationChanged: true }));
    expect(screen.getByRole("status").textContent).toContain("Destination changed");
    expect(screen.getByRole("status").textContent).toContain("api.together.xyz");
  });
});
