// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Pod, Role, WorkspaceSettings } from "@/lib/contracts";
import type { ReportedPod } from "@/lib/installations/pods";
import { TOOL_CATALOG } from "@/lib/tool-catalog";

const saveSettings = vi.fn();
vi.mock("../settings/actions", () => ({
  saveSettings: (id: string, base: number | null, value: unknown) => saveSettings(id, base, value),
}));

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

import { PodsEditor, POLL_EVERY_MS } from "./pods-editor";

afterEach(cleanup);
beforeEach(() => {
  saveSettings.mockReset();
  refresh.mockReset();
});

const INSTALLATION = "2d8ce4b6-5d9a-4f9e-8f4e-7c3b2a9d1e33";
const KEY = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl";

const backend: Role = {
  alias: "backend",
  repos: [{ url: "https://github.com/acme/api.git", access: "read" }],
  tools: ["claude-code", "python"],
  egressHosts: ["api.anthropic.com"],
  mounts: [],
};
const alice: Pod = {
  id: "alice-backend",
  role: "backend",
  owner: "Alice Martin",
  developerKeys: [KEY],
  state: "running",
};
const ready: ReportedPod = {
  id: "alice-backend",
  state: "ready",
  reason: null,
  ssh: { host: "192.168.1.20", port: 30022, fingerprint: `SHA256:${"a".repeat(43)}` },
};

function renderEditor(
  initial: WorkspaceSettings | null,
  reported: ReportedPod[] | null = null,
  baseVersion: number | null = 4,
) {
  return render(
    <PodsEditor
      installationId={INSTALLATION}
      tools={TOOL_CATALOG}
      initial={initial}
      reported={reported}
      baseVersion={baseVersion}
    />,
  );
}

const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const savedValue = () => saveSettings.mock.calls[0][2] as WorkspaceSettings;

describe("PodsEditor", () => {
  it("lists each pod with its owner, role, tools, status and ssh command", () => {
    renderEditor({ roles: [backend], pods: [alice] }, [ready]);
    const row = screen.getAllByRole("row")[1];
    const cells = within(row)
      .getAllByRole("cell")
      .map((cell) => cell.textContent);
    expect(within(row).getByRole("rowheader").textContent).toBe("alice-backend");
    expect(cells[0]).toBe("Alice Martin");
    expect(cells[1]).toBe("backend");
    expect(cells[2]).toBe("Claude Code, Python");
    expect(cells[3]).toBe("Ready");
    expect(cells[4]).toContain("ssh -p 30022 dev@192.168.1.20");
  });

  it("shows a pod the agent has not reported yet as creating, without an ssh command", () => {
    renderEditor({ roles: [backend], pods: [alice] });
    const row = screen.getAllByRole("row")[1];
    expect(within(row).getByText("Creating")).toBeTruthy();
    expect(within(row).queryByText(/ssh -p/)).toBeNull();
  });

  it("shows a failed pod with the agent's reason", () => {
    renderEditor({ roles: [backend], pods: [alice] }, [
      { id: "alice-backend", state: "failed", reason: "An image could not be pulled." },
    ]);
    expect(screen.getByText("Failed")).toBeTruthy();
    expect(screen.getByText("An image could not be pulled.")).toBeTruthy();
  });

  it("asks for a role first when the installation has none", () => {
    renderEditor(null, null, null);
    expect(screen.getByText(/create a role first/i)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "New pod" })).toBeNull();
  });

  it("creates a pod with the role's tools, saved after confirmation", async () => {
    saveSettings.mockResolvedValue({ status: "ok", version: 5 });
    renderEditor({ roles: [backend], pods: [alice] });
    click("New pod");

    fireEvent.change(screen.getByLabelText("Pod id"), { target: { value: "bob-backend" } });
    fireEvent.change(screen.getByLabelText("Developer"), { target: { value: "Bob" } });
    fireEvent.change(screen.getByLabelText("Developer keys"), {
      target: { value: `${KEY} bob\n` },
    });

    click("Review and save");
    expect(screen.getByText('Pod "bob-backend" added')).toBeTruthy();
    expect(saveSettings).not.toHaveBeenCalled();

    click("Confirm and save");
    await waitFor(() => expect(screen.getByRole("status").textContent).toMatch(/version 5/));
    expect(saveSettings.mock.calls[0].slice(0, 2)).toEqual([INSTALLATION, 4]);
    expect(savedValue().pods[1]).toEqual({
      id: "bob-backend",
      role: "backend",
      owner: "Bob",
      developerKeys: [`${KEY} bob`],
      state: "running",
    });
  });

  it("saves the pod's own tools when they are adjusted", async () => {
    saveSettings.mockResolvedValue({ status: "ok", version: 5 });
    renderEditor({ roles: [backend], pods: [] });
    click("New pod");

    fireEvent.change(screen.getByLabelText("Pod id"), { target: { value: "bob-backend" } });
    fireEvent.change(screen.getByLabelText("Developer"), { target: { value: "Bob" } });
    fireEvent.change(screen.getByLabelText("Developer keys"), { target: { value: KEY } });

    // Starts from the role's tools; unticking Python leaves only Claude Code.
    fireEvent.click(screen.getByRole("checkbox", { name: /Choose this pod's tools/ }));
    expect((screen.getByRole("checkbox", { name: /Python/ }) as HTMLInputElement).checked).toBe(
      true,
    );
    fireEvent.click(screen.getByRole("checkbox", { name: /Python/ }));

    click("Review and save");
    click("Confirm and save");
    await waitFor(() => expect(screen.getByRole("status")).toBeTruthy());
    expect(savedValue().pods[0].tools).toEqual(["claude-code"]);
  });

  it("shows the contract's errors and saves nothing", () => {
    renderEditor({ roles: [backend], pods: [] });
    click("New pod");
    fireEvent.change(screen.getByLabelText("Pod id"), { target: { value: "bob-backend" } });
    fireEvent.change(screen.getByLabelText("Developer"), { target: { value: "Bob" } });
    click("Review and save");

    expect(screen.getByRole("alert").textContent).toContain(
      "Developer keys: Add the developer's public key.",
    );
    expect(saveSettings).not.toHaveBeenCalled();
  });

  it("stops a running pod after confirmation", async () => {
    saveSettings.mockResolvedValue({ status: "ok", version: 5 });
    renderEditor({ roles: [backend], pods: [alice] }, [ready]);
    click("Stop alice-backend");
    expect(screen.getByText('Pod "alice-backend" changed: state running → stopped')).toBeTruthy();
    click("Confirm and save");
    await waitFor(() => expect(screen.getByRole("status")).toBeTruthy());
    expect(savedValue().pods[0].state).toBe("stopped");
  });

  it("starts a stopped pod after confirmation", async () => {
    saveSettings.mockResolvedValue({ status: "ok", version: 5 });
    renderEditor({ roles: [backend], pods: [{ ...alice, state: "stopped" }] });
    click("Start alice-backend");
    expect(screen.getByText('Pod "alice-backend" changed: state stopped → running')).toBeTruthy();
    click("Confirm and save");
    await waitFor(() => expect(screen.getByRole("status")).toBeTruthy());
    expect(savedValue().pods[0].state).toBe("running");
  });

  it("deletes a pod after confirmation", async () => {
    saveSettings.mockResolvedValue({ status: "ok", version: 5 });
    renderEditor({ roles: [backend], pods: [alice] });
    click("Delete alice-backend");
    expect(screen.getByText('Pod "alice-backend" removed')).toBeTruthy();
    click("Confirm and save");
    await waitFor(() => expect(screen.getByRole("status")).toBeTruthy());
    expect(savedValue().pods).toEqual([]);
  });

  it("shows a deleted pod the agent still reports as deleting, with nothing to click", () => {
    renderEditor({ roles: [backend], pods: [] }, [{ ...ready, id: "gone-pod" }]);
    const row = screen.getAllByRole("row")[1];
    expect(within(row).getByText("Deleting")).toBeTruthy();
    expect(within(row).queryByRole("button")).toBeNull();
  });

  it("shows the server's refusal and keeps the list", async () => {
    saveSettings.mockResolvedValue({ status: "error", message: "Someone saved newer settings." });
    renderEditor({ roles: [backend], pods: [alice] });
    click("Delete alice-backend");
    click("Confirm and save");
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toBe("Someone saved newer settings."),
    );
    expect(screen.getByRole("button", { name: "Delete alice-backend" })).toBeTruthy();
  });

  it("refreshes the page while a pod is on its way somewhere, and stops when all have arrived", () => {
    vi.useFakeTimers();
    try {
      renderEditor({ roles: [backend], pods: [alice] });
      vi.advanceTimersByTime(POLL_EVERY_MS);
      expect(refresh).toHaveBeenCalledTimes(1);
      cleanup();

      renderEditor({ roles: [backend], pods: [alice] }, [ready]);
      vi.advanceTimersByTime(POLL_EVERY_MS * 3);
      expect(refresh).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
