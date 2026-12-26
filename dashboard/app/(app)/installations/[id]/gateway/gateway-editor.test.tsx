// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Role, WorkspaceSettings } from "@/lib/contracts";
import type { ProviderKeyStatus } from "@/lib/installations/provider-key";

const saveSettings = vi.fn();
vi.mock("../settings/actions", () => ({
  saveSettings: (id: string, base: number | null, value: unknown) => saveSettings(id, base, value),
}));

import { GatewayEditor } from "./gateway-editor";

afterEach(cleanup);
beforeEach(() => {
  saveSettings.mockReset().mockResolvedValue({ status: "ok", version: 5 });
});

const INSTALLATION = "2d8ce4b6-5d9a-4f9e-8f4e-7c3b2a9d1e33";
const backend: Role = {
  alias: "backend",
  repos: [],
  tools: ["codex"],
  egressHosts: [],
  mounts: [],
};
const plain: WorkspaceSettings = { roles: [backend], pods: [] };
const withGateway: WorkspaceSettings = {
  ...plain,
  gateway: {
    baseUrl: "https://api.together.xyz/v1",
    models: [{ alias: "qwen3-coder", model: "Qwen/Qwen3-Coder-480B-A35B-Instruct" }],
  },
};

const SAVED: ProviderKeyStatus = {
  status: "saved",
  version: 3,
  destination: "api.together.xyz",
  savedAt: "2026-12-17T09:00:00+00:00",
  inUse: true,
  test: { result: "valid" },
  machineReports: true,
};

function renderEditor(
  initial: WorkspaceSettings | null,
  keyStatus: ProviderKeyStatus = { status: "none" },
) {
  return render(
    <GatewayEditor
      installationId={INSTALLATION}
      initial={initial}
      baseVersion={initial ? 4 : null}
      keyStatus={keyStatus}
    />,
  );
}
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const type = (label: string | RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label, { selector: "input" }), { target: { value } });

describe("GatewayEditor: the provider and its models", () => {
  it("shows what is saved", () => {
    renderEditor(withGateway);
    expect((screen.getByLabelText(/provider address/i) as HTMLInputElement).value).toBe(
      "https://api.together.xyz/v1",
    );
    expect((screen.getByLabelText(/model name/i) as HTMLInputElement).value).toBe("qwen3-coder");
  });

  it("saves a gateway as a new version of the whole settings, after a confirmation", async () => {
    renderEditor(plain);
    type(/provider address/i, "https://api.together.xyz/v1");
    type(/model name/i, "qwen3-coder");
    type(/provider's name for it/i, "Qwen/Qwen3-Coder-480B-A35B-Instruct");
    click(/review and save/i);
    expect(await screen.findByText(/Model gateway added/)).toBeTruthy();
    click(/confirm and save/i);
    await waitFor(() => expect(saveSettings).toHaveBeenCalledTimes(1));
    expect(saveSettings).toHaveBeenCalledWith(INSTALLATION, 4, withGateway);
  });

  it("says what is wrong instead of saving an address that is not https", () => {
    renderEditor(plain);
    type(/provider address/i, "http://api.together.xyz/v1");
    type(/model name/i, "qwen3-coder");
    type(/provider's name for it/i, "Qwen/Qwen3-Coder-480B-A35B-Instruct");
    click(/review and save/i);
    expect(screen.getByRole("alert").textContent).toMatch(/https/);
    expect(saveSettings).not.toHaveBeenCalled();
  });

  it("removes the gateway without touching roles or pods", async () => {
    renderEditor(withGateway);
    click(/remove the gateway/i);
    expect(await screen.findByText(/Model gateway removed/)).toBeTruthy();
    click(/confirm and save/i);
    await waitFor(() => expect(saveSettings).toHaveBeenCalledWith(INSTALLATION, 4, plain));
  });

  it("explains that an installation with no role cannot have one", () => {
    renderEditor(null);
    expect(screen.getByText(/create a role first/i)).toBeTruthy();
  });
});

describe("GatewayEditor: the provider key", () => {
  it("never takes the key: it shows its status and where to enter it", () => {
    renderEditor(withGateway, SAVED);
    expect(screen.queryByLabelText(/provider key/i, { selector: "input" })).toBeNull();
    expect(screen.getByText(/in use/i)).toBeTruthy();
    const link = screen.getByRole("link", { name: /keys & access/i });
    expect(link.getAttribute("href")).toBe(`/installations/${INSTALLATION}/keys`);
  });

  it("says so when no key is saved yet", () => {
    renderEditor(withGateway, { status: "none" });
    expect(screen.getByText(/no key is saved/i)).toBeTruthy();
  });

  it("points to Keys & access after saving a gateway that has no key", async () => {
    renderEditor(plain, { status: "no-gateway" });
    type(/provider address/i, "https://api.together.xyz/v1");
    type(/model name/i, "qwen3-coder");
    type(/provider's name for it/i, "Qwen/Qwen3-Coder-480B-A35B-Instruct");
    click(/review and save/i);
    click(/confirm and save/i);
    const saved = await screen.findByRole("status");
    expect(saved.textContent).toMatch(/enter the provider key/i);
    expect(within(saved).getByRole("link", { name: /keys & access/i })).toBeTruthy();
  });

  it("points there too after moving the gateway away from where the key was sealed for", async () => {
    renderEditor(withGateway, SAVED);
    type(/provider address/i, "https://api.fireworks.ai/inference/v1");
    click(/review and save/i);
    click(/confirm and save/i);
    const saved = await screen.findByRole("status");
    expect(saved.textContent).toMatch(/enter the provider key/i);
  });

  const SET_ON_MACHINE: ProviderKeyStatus = {
    status: "set-on-machine",
    destinationChanged: false,
    gatewayHost: "api.together.xyz",
    ignoredVersion: null,
  };

  it("asks nothing more of a key set on the machine for the gateway's host", async () => {
    renderEditor(withGateway, SET_ON_MACHINE);
    type(/model name/i, "qwen3-coder-next");
    click(/review and save/i);
    click(/confirm and save/i);
    const saved = await screen.findByRole("status");
    expect(saved.textContent).not.toMatch(/provider key/i);
  });

  it("asks to set it again on the machine after moving the gateway away from its host", async () => {
    renderEditor(withGateway, SET_ON_MACHINE);
    type(/provider address/i, "https://api.fireworks.ai/inference/v1");
    click(/review and save/i);
    click(/confirm and save/i);
    const saved = await screen.findByRole("status");
    expect(saved.textContent).toMatch(/set the provider key again on the machine/i);
    expect(saved.textContent).not.toMatch(/enter the provider key/i);
    expect(within(saved).getByRole("link", { name: /keys & access/i })).toBeTruthy();
  });

  it("asks nothing more after a change that keeps the key's destination", async () => {
    renderEditor(withGateway, SAVED);
    type(/model name/i, "qwen3-coder-next");
    click(/review and save/i);
    click(/confirm and save/i);
    const saved = await screen.findByRole("status");
    expect(saved.textContent).not.toMatch(/enter the provider key/i);
  });
});
