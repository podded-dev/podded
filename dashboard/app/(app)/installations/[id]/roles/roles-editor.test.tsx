// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type {
  ApplicationSecret,
  BlockedHost,
  Hardware,
  Role,
  WorkspaceSettings,
} from "@/lib/contracts";
import type { BlockedHostDismissal } from "@/lib/installations/blocked-hosts";
import { TOOL_CATALOG } from "@/lib/tool-catalog";

const saveSettings = vi.fn();
vi.mock("../settings/actions", () => ({
  saveSettings: (id: string, base: number | null, value: unknown) => saveSettings(id, base, value),
}));

const dismissBlockedHost = vi.fn();
const followRenamedRole = vi.fn();
vi.mock("./actions", () => ({
  dismissBlockedHost: (...args: unknown[]) => dismissBlockedHost(...args),
  followRenamedRole: (...args: unknown[]) => followRenamedRole(...args),
}));

import { RolesEditor } from "./roles-editor";

afterEach(cleanup);
beforeEach(() => {
  saveSettings.mockReset();
  dismissBlockedHost.mockReset();
  followRenamedRole.mockReset().mockResolvedValue({ status: "ok" });
});

const INSTALLATION = "2d8ce4b6-5d9a-4f9e-8f4e-7c3b2a9d1e33";
const KEY = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl";

const backend: Role = {
  alias: "backend",
  repos: [{ url: "https://github.com/acme/api.git", access: "read" }],
  tools: ["claude-code", "python"],
  egressHosts: ["api.anthropic.com", "pypi.org"],
  mounts: [],
};
const web: Role = { ...backend, alias: "web", tools: ["node"] };
const alicePod = {
  id: "alice",
  role: "backend",
  owner: "Alice",
  developerKeys: [KEY],
  state: "running" as const,
};

// An application secret's public part (#303): bound to a host both roles allow.
const stripe: ApplicationSecret = {
  name: "STRIPE_KEY",
  placeholder: "podded_placeholder_k3q7wz2n5x4m6pa2hb7ve5ty4rc3dj6s",
  boundHosts: ["api.stripe.com"],
  roles: ["backend", "web"],
};
const withStripe = (role: Role): Role => ({
  ...role,
  egressHosts: [...role.egressHosts, "api.stripe.com"],
});

function renderEditor(
  initial: WorkspaceSettings | null,
  baseVersion: number | null = 4,
  hardware: Hardware | null = null,
  blocked: { reported: BlockedHost[] | null; dismissals: BlockedHostDismissal[] } = {
    reported: null,
    dismissals: [],
  },
) {
  return render(
    <RolesEditor
      installationId={INSTALLATION}
      tools={TOOL_CATALOG}
      initial={initial}
      baseVersion={baseVersion}
      hardware={hardware}
      blockedHosts={blocked.reported}
      dismissals={blocked.dismissals}
      applied={initial}
    />,
  );
}

const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const openTab = (name: string | RegExp) => fireEvent.click(screen.getByRole("tab", { name }));
const savedValue = () => saveSettings.mock.calls[0][2] as WorkspaceSettings;

describe("RolesEditor", () => {
  it("lists the roles with their tools and how many pods use them", () => {
    renderEditor({ roles: [backend, web], pods: [alicePod] });
    const rows = screen.getAllByRole("row").slice(1);
    expect(rows.map((row) => within(row).getAllByRole("cell")[0].textContent)).toEqual([
      "Claude Code, Python",
      "Node.js",
    ]);
    expect(within(rows[0]).getByText("1 pod")).toBeTruthy();
  });

  it("starts with no roles on an installation that has no version yet", () => {
    renderEditor(null, null);
    expect(screen.getByText(/no roles yet/i)).toBeTruthy();
  });

  it("creates a first role from the Backend preset, saved as version 1 after confirmation", async () => {
    saveSettings.mockResolvedValue({ status: "ok", version: 1 });
    renderEditor(null, null);
    fireEvent.change(screen.getByLabelText("Start from"), { target: { value: "backend" } });
    click("New role");

    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("backend");
    expect((screen.getByRole("checkbox", { name: /Go/ }) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByRole("checkbox", { name: /^Codex \d/ }) as HTMLInputElement).checked).toBe(
      false,
    );

    click("Review and save");
    expect(screen.getByText('Role "backend" added')).toBeTruthy();
    expect(saveSettings).not.toHaveBeenCalled();

    click("Confirm and save");
    await waitFor(() => expect(screen.getByRole("status").textContent).toMatch(/version 1/));
    expect(saveSettings.mock.calls[0].slice(0, 2)).toEqual([INSTALLATION, null]);
    expect(savedValue()).toMatchObject({
      roles: [{ alias: "backend", tools: ["claude-code", "python", "go"] }],
      pods: [],
    });
  });

  it("shows each tool of the catalog with its version and size", () => {
    renderEditor(null, null);
    click("New role");
    const claude = TOOL_CATALOG.find((tool) => tool.alias === "claude-code")!;
    const label = screen.getByRole("checkbox", { name: /^Claude Code \d/ }).closest("label")!;
    expect(label.textContent).toContain(claude.version);
    expect(label.textContent).toContain(`${claude.sizeMb} MB`);
  });

  it("edits a role: repositories, tools, hosts and folders", async () => {
    saveSettings.mockResolvedValue({ status: "ok", version: 5 });
    renderEditor({ roles: [backend], pods: [] });
    click("Edit backend");

    openTab("Code");
    click("Add repository");
    fireEvent.change(screen.getByLabelText("Repository 2 address"), {
      target: { value: "https://github.com/acme/web.git" },
    });
    fireEvent.change(screen.getByLabelText("Repository 2 access"), {
      target: { value: "write" },
    });
    click("Add folder");
    fireEvent.change(screen.getByLabelText("Folder 1 path"), {
      target: { value: "/data/fixtures" },
    });
    openTab("General");
    fireEvent.click(screen.getByRole("checkbox", { name: /Python/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: /^Codex \d/ }));
    openTab("Network");
    fireEvent.change(screen.getByLabelText("Allowed hosts"), {
      target: { value: "api.anthropic.com\n\n  api.openai.com \n" },
    });

    click("Review and save");
    click("Confirm and save");
    await waitFor(() => expect(screen.getByRole("status")).toBeTruthy());
    expect(saveSettings.mock.calls[0][1]).toBe(4);
    expect(savedValue().roles).toEqual([
      {
        alias: "backend",
        repos: [
          { url: "https://github.com/acme/api.git", access: "read" },
          { url: "https://github.com/acme/web.git", access: "write" },
        ],
        tools: ["claude-code", "codex"],
        egressHosts: ["api.anthropic.com", "api.openai.com"],
        mounts: [{ path: "/data/fixtures", access: "read-only" }],
      },
    ]);
  });

  it("warns about a memory limit above the machine's memory, and saves it anyway", async () => {
    saveSettings.mockResolvedValue({ status: "ok", version: 5 });
    const hardware = {
      ram_mb: 8000,
      disk_free_mb: 100_000,
      cpu_cores: 4,
      gpu_count: 0,
      gpu_memory_mb: 0,
    };
    renderEditor({ roles: [backend], pods: [] }, 4, hardware);
    click("Edit backend");
    fireEvent.change(screen.getByRole("slider", { name: "Memory limit per pod" }), {
      target: { value: "16" },
    });
    expect(screen.getByText(/more memory than this machine has \(7.8Gi\)/)).toBeTruthy();

    click("Review and save");
    click("Confirm and save");
    await waitFor(() => expect(screen.getByRole("status")).toBeTruthy());
    expect(savedValue().roles[0].resources).toEqual({ memory: "16Gi" });
  });

  it("shows the contract's errors next to where they are, and saves nothing", () => {
    renderEditor({ roles: [backend], pods: [] });
    click("Edit backend");
    fireEvent.change(screen.getByLabelText("Repository 1 address"), {
      target: { value: "git@github.com:acme/api.git" },
    });
    fireEvent.change(screen.getByLabelText("Allowed hosts"), {
      target: { value: "*.npmjs.org" },
    });
    click("Review and save");

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain(
      "Repository 1: Enter the repository's https:// address (for example https://github.com/acme/api.git), without a password or token.",
    );
    expect(alert.textContent).toContain(
      "Allowed host 1: Enter a hostname such as registry.npmjs.org: lowercase, no *, no port, no https://.",
    );
    expect(screen.queryByRole("button", { name: "Confirm and save" })).toBeNull();
    // The form opens the first tab with something to fix, and marks the other one.
    expect(screen.getByRole("tab", { name: /^Code, has a problem/ })).toHaveProperty(
      "ariaSelected",
      "true",
    );
    expect(screen.getByRole("tab", { name: /^Network, has a problem/ })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "General" })).toBeTruthy();
  });

  it("refuses a second role with the same name", () => {
    renderEditor({ roles: [backend], pods: [] });
    fireEvent.change(screen.getByLabelText("Start from"), { target: { value: "backend" } });
    click("New role");
    click("Review and save");
    expect(screen.getByRole("alert").textContent).toContain(
      'Name: The role alias "backend" is used more than once.',
    );
  });

  it("says when nothing changed", () => {
    renderEditor({ roles: [backend], pods: [] });
    click("Edit backend");
    click("Review and save");
    expect(screen.getByRole("alert").textContent).toMatch(/nothing changed/i);
  });

  it("moves the pods of a renamed role to its new name", async () => {
    saveSettings.mockResolvedValue({ status: "ok", version: 5 });
    renderEditor({ roles: [backend], pods: [alicePod] });
    click("Edit backend");
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "api" } });
    click("Review and save");
    expect(screen.getByText('Pod "alice" changed: role backend → api')).toBeTruthy();
    click("Confirm and save");
    await waitFor(() => expect(screen.getByRole("status")).toBeTruthy());
    expect(savedValue().pods[0].role).toBe("api");
  });

  it("deletes a role after confirmation", async () => {
    saveSettings.mockResolvedValue({ status: "ok", version: 5 });
    renderEditor({ roles: [backend, web], pods: [] });
    click("Delete web");
    expect(screen.getByText('Role "web" removed')).toBeTruthy();
    click("Confirm and save");
    await waitFor(() => expect(screen.getByRole("status")).toBeTruthy());
    expect(savedValue().roles.map((role) => role.alias)).toEqual(["backend"]);
  });

  it("does not delete a role that pods use, or the last role", () => {
    renderEditor({ roles: [backend, web], pods: [alicePod] });
    click("Delete backend");
    expect(screen.getByRole("alert").textContent).toBe(
      'The role "backend" is used by pods (alice). Delete them or move them to another role first.',
    );
    cleanup();

    renderEditor({ roles: [web], pods: [] });
    click("Delete web");
    expect(screen.getByRole("alert").textContent).toMatch(/at least one role/i);
    expect(saveSettings).not.toHaveBeenCalled();
  });

  it("shows the server's refusal and keeps the roles as they were", async () => {
    saveSettings.mockResolvedValue({ status: "error", message: "Someone saved newer settings." });
    renderEditor({ roles: [backend, web], pods: [] });
    click("Delete web");
    click("Confirm and save");
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toBe("Someone saved newer settings."),
    );
    expect(screen.getByRole("button", { name: "Edit web" })).toBeTruthy();
  });

  it("saves the next change on top of the version it just made", async () => {
    saveSettings.mockResolvedValue({ status: "ok", version: 5 });
    renderEditor({ roles: [backend, web], pods: [] });
    click("Delete web");
    click("Confirm and save");
    await waitFor(() => expect(screen.getByRole("status")).toBeTruthy());

    saveSettings.mockResolvedValue({ status: "ok", version: 6 });
    fireEvent.change(screen.getByLabelText("Start from"), { target: { value: "frontend" } });
    click("New role");
    click("Review and save");
    click("Confirm and save");
    await waitFor(() => expect(screen.getByRole("status").textContent).toMatch(/version 6/));
    expect(saveSettings.mock.calls[1][1]).toBe(5);
  });

  describe("hosts anyone can write to", () => {
    it("warns, before saving, about one the role now allows, and saves it anyway", async () => {
      saveSettings.mockResolvedValue({ status: "ok", version: 5 });
      renderEditor({ roles: [backend], pods: [] });
      click("Edit backend");
      fireEvent.change(screen.getByLabelText("Allowed hosts"), {
        target: { value: "api.anthropic.com\npypi.org\ngithub.com" },
      });
      click("Review and save");

      const warnings = screen.getByRole("region", { name: "Hosts anyone can write to" });
      expect(warnings.textContent).toContain(
        'The role "backend" now allows github.com: anyone can create an account there and push code to it, so a pod could send your code to a repository outside your company.',
      );
      expect(warnings.textContent).toContain("You can still save.");

      click("Confirm and save");
      await waitFor(() => expect(screen.getByRole("status")).toBeTruthy());
      expect(savedValue().roles[0].egressHosts).toContain("github.com");
    });

    it("does not warn again about one the role already allowed, even renamed", () => {
      const withGithub = { ...backend, egressHosts: [...backend.egressHosts, "github.com"] };
      renderEditor({ roles: [withGithub], pods: [] });
      click("Edit backend");
      fireEvent.change(screen.getByLabelText("Name"), { target: { value: "api" } });
      fireEvent.click(screen.getByRole("checkbox", { name: /^Codex \d/ }));
      click("Review and save");
      expect(screen.getByRole("button", { name: "Confirm and save" })).toBeTruthy();
      expect(screen.queryByRole("region", { name: "Hosts anyone can write to" })).toBeNull();
    });

    it("warns about one a new role allows, for that role only", () => {
      renderEditor({ roles: [backend], pods: [] });
      fireEvent.change(screen.getByLabelText("Start from"), { target: { value: "frontend" } });
      click("New role");
      click("Review and save");
      const warnings = within(screen.getByRole("region", { name: "Hosts anyone can write to" }));
      expect(warnings.getAllByRole("listitem").map((item) => item.textContent)).toEqual([
        expect.stringMatching(/^The role "frontend" now allows github\.com: /),
        expect.stringMatching(
          /^The role "frontend" now allows registry\.npmjs\.org: anyone can publish a package there \(npm publish\)/,
        ),
      ]);
    });
  });

  describe("application secrets", () => {
    const withSecrets: WorkspaceSettings = {
      roles: [withStripe(backend), withStripe(web)],
      pods: [],
      applicationSecrets: [stripe],
    };

    it("keeps them when a role is edited", async () => {
      saveSettings.mockResolvedValue({ status: "ok", version: 5 });
      renderEditor(withSecrets);
      click("Edit backend");
      fireEvent.click(screen.getByRole("checkbox", { name: /^Codex \d/ }));
      click("Review and save");
      click("Confirm and save");
      await waitFor(() => expect(screen.getByRole("status")).toBeTruthy());
      expect(savedValue().applicationSecrets).toEqual([stripe]);
    });

    it("gives a renamed role's secrets to its new name", async () => {
      saveSettings.mockResolvedValue({ status: "ok", version: 5 });
      renderEditor(withSecrets);
      click("Edit backend");
      fireEvent.change(screen.getByLabelText("Name"), { target: { value: "api" } });
      click("Review and save");
      expect(
        screen.getByText(
          'Application secret "STRIPE_KEY" changed: roles added api, removed backend',
        ),
      ).toBeTruthy();
      expect(
        screen.getByText('The role "backend" is renamed "api": it still receives STRIPE_KEY.'),
      ).toBeTruthy();
      click("Confirm and save");
      await waitFor(() => expect(screen.getByRole("status")).toBeTruthy());
      expect(savedValue().applicationSecrets).toEqual([{ ...stripe, roles: ["api", "web"] }]);
    });

    it("explains, before saving, that a deleted role no longer receives its secrets", async () => {
      saveSettings.mockResolvedValue({ status: "ok", version: 5 });
      renderEditor(withSecrets);
      click("Delete web");
      expect(screen.getByText('Role "web" removed')).toBeTruthy();
      expect(
        screen.getByText('Application secret "STRIPE_KEY" changed: roles removed web'),
      ).toBeTruthy();
      expect(
        screen.getByText('The role "web" is deleted, so it no longer receives STRIPE_KEY.'),
      ).toBeTruthy();
      expect(saveSettings).not.toHaveBeenCalled();
      click("Confirm and save");
      await waitFor(() => expect(screen.getByRole("status")).toBeTruthy());
      expect(savedValue().applicationSecrets).toEqual([{ ...stripe, roles: ["backend"] }]);
    });

    it("explains, before saving, that a role no longer allowing a bound host no longer receives the secret", async () => {
      saveSettings.mockResolvedValue({ status: "ok", version: 5 });
      renderEditor(withSecrets);
      click("Edit backend");
      fireEvent.change(screen.getByLabelText("Allowed hosts"), {
        target: { value: "api.anthropic.com\npypi.org" },
      });
      click("Review and save");
      expect(
        screen.getByText(
          'The role "backend" no longer receives STRIPE_KEY: it is bound to api.stripe.com, which the role no longer allows.',
        ),
      ).toBeTruthy();
      expect(
        screen.getByText('Application secret "STRIPE_KEY" changed: roles removed backend'),
      ).toBeTruthy();
      click("Confirm and save");
      await waitFor(() => expect(screen.getByRole("status")).toBeTruthy());
      expect(savedValue().applicationSecrets).toEqual([{ ...stripe, roles: ["web"] }]);
    });
  });

  describe("blocked hosts (#315)", () => {
    const bobPod = { ...alicePod, id: "bob", role: "web", owner: "Bob" };
    const settings: WorkspaceSettings = { roles: [backend, web], pods: [alicePod, bobPod] };
    const refused = (pod: string, host: string, count: number, last: string): BlockedHost => ({
      pod,
      host,
      count,
      first: "2026-12-19T08:00:00Z",
      last,
    });
    const reported = [
      refused("alice", "crates.io", 3, "2026-12-20T09:30:00Z"),
      refused("alice", "pastebin.com", 1, "2026-12-20T09:12:41Z"),
      refused("bob", "cdn.jsdelivr.net", 2, "2026-12-20T08:00:00Z"),
    ];
    const blockedRegion = () => within(screen.getByRole("region", { name: "Blocked hosts" }));

    it("lists, per role, each host its pods were refused, with which pods and how often", () => {
      renderEditor(settings, 4, null, { reported, dismissals: [] });
      const backendHosts = within(
        blockedRegion().getByRole("table", { name: "Blocked for backend" }),
      );
      const rows = backendHosts.getAllByRole("row").slice(1);
      expect(rows.map((row) => within(row).getByRole("rowheader").textContent)).toEqual([
        "crates.io",
        "pastebin.com",
      ]);
      expect(within(rows[0]).getAllByRole("cell")[0].textContent).toBe("alice");
      expect(within(rows[0]).getAllByRole("cell")[1].textContent).toBe("3");
      expect(blockedRegion().getByRole("table", { name: "Blocked for web" })).toBeTruthy();
    });

    it("says so when no pod was refused a host, and nothing before the machine reported any", () => {
      renderEditor(settings, 4, null, { reported: [], dismissals: [] });
      expect(blockedRegion().getByText(/No pod was refused a host/)).toBeTruthy();
      cleanup();
      renderEditor(settings);
      expect(screen.queryByRole("region", { name: "Blocked hosts" })).toBeNull();
    });

    it("allows a host for the role through the usual review, saying which pod asked", async () => {
      saveSettings.mockResolvedValue({ status: "ok", version: 5 });
      renderEditor(settings, 4, null, { reported, dismissals: [] });
      click("Allow pastebin.com for backend");

      expect(screen.getByText(/pastebin\.com was asked for by alice/)).toBeTruthy();
      // The warning about hosts anyone can write to (#304) comes with it.
      expect(
        screen.getByRole("region", { name: "Hosts anyone can write to" }).textContent,
      ).toContain('The role "backend" now allows pastebin.com');
      expect(saveSettings).not.toHaveBeenCalled();

      click("Confirm and save");
      await waitFor(() =>
        expect(screen.getByRole("status").textContent).toBe("Saved as version 5."),
      );
      expect(savedValue().roles[0].egressHosts).toEqual([...backend.egressHosts, "pastebin.com"]);
      expect(savedValue().roles[1]).toEqual(web);
      // Allowed, but still refused until the machine applies version 5.
      const row = within(blockedRegion().getByRole("row", { name: /pastebin\.com/ }));
      expect(row.getByText("Allowed, not applied yet")).toBeTruthy();
      expect(row.queryByRole("button", { name: /Allow/ })).toBeNull();
    });

    it("cancelling the review allows nothing", () => {
      renderEditor(settings, 4, null, { reported, dismissals: [] });
      click("Allow crates.io for backend");
      click("Cancel");
      expect(saveSettings).not.toHaveBeenCalled();
      expect(blockedRegion().getByText("crates.io")).toBeTruthy();
    });

    it("dismisses a host for the role through the last time shown, and hides it", async () => {
      dismissBlockedHost.mockResolvedValue({ status: "ok" });
      renderEditor(settings, 4, null, { reported, dismissals: [] });
      click("Dismiss crates.io for backend");
      await waitFor(() => expect(blockedRegion().queryByText("crates.io")).toBeNull());
      expect(dismissBlockedHost).toHaveBeenCalledWith(
        INSTALLATION,
        "backend",
        "crates.io",
        "2026-12-20T09:30:00Z",
      );
      expect(saveSettings).not.toHaveBeenCalled();
    });

    it("keeps a dismissal with its role when the role is renamed", async () => {
      saveSettings.mockResolvedValue({ status: "ok", version: 5 });
      const dismissals = [{ role: "backend", host: "crates.io", through: "2026-12-20T09:30:00Z" }];
      renderEditor(settings, 4, null, { reported, dismissals });
      click("Edit backend");
      fireEvent.change(screen.getByLabelText("Name"), { target: { value: "api" } });
      click("Review and save");
      click("Confirm and save");
      await waitFor(() =>
        expect(followRenamedRole).toHaveBeenCalledWith(INSTALLATION, "backend", "api"),
      );
      await waitFor(() => expect(screen.getByRole("status")).toBeTruthy());
      const api = within(blockedRegion().getByRole("table", { name: "Blocked for api" }));
      expect(api.queryByText("crates.io")).toBeNull();
      expect(api.getByText("pastebin.com")).toBeTruthy();
    });

    it("keeps the host and says why when it cannot be dismissed", async () => {
      dismissBlockedHost.mockResolvedValue({
        status: "error",
        message: "You are not allowed to do that.",
      });
      renderEditor(settings, 4, null, { reported, dismissals: [] });
      click("Dismiss crates.io for backend");
      await waitFor(() =>
        expect(screen.getByRole("alert").textContent).toBe("You are not allowed to do that."),
      );
      expect(blockedRegion().getByText("crates.io")).toBeTruthy();
    });
  });
});
