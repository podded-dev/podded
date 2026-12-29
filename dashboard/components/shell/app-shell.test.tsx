// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Link from "next/link";

let pathname = "/installations";
vi.mock("next/navigation", () => ({
  usePathname: () => pathname,
  useRouter: () => ({ refresh: () => {} }),
}));

import type { NavInstallation } from "@/lib/installations/nav-installation";

import { AppShell } from "./app-shell";
import { EmptyState } from "./empty-state";
import { PageHeader } from "./page-header";
import { THEME_STORAGE_KEY } from "./theme";

const PARIS: NavInstallation = {
  id: "0b6ac2f4-3b7e-4d7c-8d2c-5a1f0e7b9c11",
  name: "paris-01",
  mode: "workspaces",
  archived: false,
};
const LYON: NavInstallation = {
  id: "1c7bd3a5-4c8f-4e8d-9e3d-6b2a1f8c0d22",
  name: "lyon-02",
  mode: "chat",
  archived: false,
};

const LILLE: NavInstallation = {
  id: "2d8ce4b6-5d9a-4f9e-af4e-7c3b2a9d1e33",
  name: "lille-04",
  mode: "workspaces",
  archived: false,
};

const shell = (
  children: React.ReactNode = <p>page content</p>,
  installations: NavInstallation[] = [PARIS, LYON],
) => (
  <AppShell organizationName="Acme Corp" userEmail="ana@acme.test" installations={installations}>
    {children}
  </AppShell>
);

const links = (nav: HTMLElement) =>
  within(nav)
    .getAllByRole("link")
    .map((a) => [a.textContent, a.getAttribute("href")]);

/** The one link the sidebar announces as the page you are on. */
const current = () =>
  Array.from(document.querySelector("aside")!.querySelectorAll('[aria-current="page"]')).map(
    (a) => a.textContent,
  );

/** The labelled navigation groups of the sidebar, in order, apart from the header's trail. */
const sidebarGroups = () =>
  Array.from(document.querySelector("aside")!.querySelectorAll("nav")).map((nav) =>
    nav.getAttribute("aria-label"),
  );

const breadcrumb = () => screen.getByRole("navigation", { name: "Breadcrumb" });
const steps = () => within(breadcrumb()).getAllByRole("listitem");
/** The steps of the trail: the separators between them are hidden from the accessibility tree. */
const crumbs = () => steps().map((step) => step.textContent);
/** The one step the trail announces as the page you are on. */
const currentCrumb = () =>
  steps()
    .filter((step) => step.getAttribute("aria-current") === "page")
    .map((step) => step.textContent);

beforeEach(() => {
  pathname = "/installations";
  window.localStorage.clear();
  document.documentElement.classList.remove("dark");
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    onchange: null,
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
});
afterEach(cleanup);

/** Base UI opens on pointer events, so send the real sequence. */
async function click(element: HTMLElement) {
  await act(async () => {
    fireEvent.pointerDown(element, { button: 0, pointerType: "mouse" });
    fireEvent.mouseDown(element, { button: 0 });
    fireEvent.pointerUp(element, { button: 0, pointerType: "mouse" });
    fireEvent.mouseUp(element, { button: 0 });
    fireEvent.click(element, { button: 0 });
  });
}

describe("AppShell", () => {
  it("renders the page inside a main landmark", () => {
    render(shell());
    expect(within(screen.getByRole("main")).getByText("page content")).toBeTruthy();
  });

  it("shows the organization name and the user's email from its props", () => {
    render(shell());
    expect(screen.getAllByText("Acme Corp").length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: /account menu for ana@acme.test/i })).toBeTruthy();
  });

  it("offers a skip link to the main content", () => {
    render(shell());
    const skip = screen.getByRole("link", { name: "Skip to content" });
    expect(skip.getAttribute("href")).toBe("#main-content");
    expect(screen.getByRole("main").id).toBe("main-content");
  });

  it("has Installations, GitHub and Audit log in the organization's navigation", () => {
    render(shell());
    expect(links(screen.getByRole("navigation", { name: "Organization" }))).toEqual([
      ["Installations", "/installations"],
      ["GitHub", "/github"],
      ["Audit log", "/audit"],
    ]);
  });

  it("marks the current page, including pages below it", () => {
    pathname = "/installations/new";
    render(shell());
    const nav = screen.getByRole("navigation", { name: "Organization" });
    expect(
      within(nav).getByRole("link", { name: "Installations" }).getAttribute("aria-current"),
    ).toBe("page");
    expect(current()).toEqual(["Installations"]);
  });
});

describe("the installation's navigation", () => {
  it("offers the pages of a machine running pods, under its own name", () => {
    pathname = `/installations/${PARIS.id}/pods`;
    render(shell());
    expect(links(screen.getByRole("navigation", { name: "paris-01" }))).toEqual([
      ["Overview", `/installations/${PARIS.id}`],
      ["Roles", `/installations/${PARIS.id}/roles`],
      ["Pods", `/installations/${PARIS.id}/pods`],
      ["Previews", `/installations/${PARIS.id}/previews`],
      ["Model gateway", `/installations/${PARIS.id}/gateway`],
      ["Keys & access", `/installations/${PARIS.id}/keys`],
      ["Cost", `/installations/${PARIS.id}/cost`],
      ["History", `/installations/${PARIS.id}/history`],
    ]);
  });

  it("offers Overview, Settings and History for a machine running chat", () => {
    pathname = `/installations/${LYON.id}`;
    render(shell());
    expect(links(screen.getByRole("navigation", { name: "lyon-02" }))).toEqual([
      ["Overview", `/installations/${LYON.id}`],
      ["Settings", `/installations/${LYON.id}/settings`],
      ["History", `/installations/${LYON.id}/history`],
    ]);
  });

  it("offers no page of either mode for a machine that has not reported", () => {
    const quiet: NavInstallation = { ...LYON, name: "nice-03", mode: null };
    pathname = `/installations/${quiet.id}`;
    render(shell(<p>page content</p>, [quiet]));
    expect(
      links(screen.getByRole("navigation", { name: "nice-03" })).map(([label]) => label),
    ).toEqual(["Overview", "History"]);
  });

  it("keeps the organization's group below it, so both scopes are always reachable", () => {
    pathname = `/installations/${PARIS.id}/cost`;
    render(shell());
    expect(sidebarGroups()).toEqual(["paris-01", "Organization"]);
    expect(links(screen.getByRole("navigation", { name: "Organization" }))).toEqual([
      ["Installations", "/installations"],
      ["GitHub", "/github"],
      ["Audit log", "/audit"],
    ]);
  });

  it("separates the two groups, the organization's below the separator", () => {
    pathname = `/installations/${PARIS.id}/cost`;
    const { container } = render(shell());
    const sidebar = container.querySelector("aside");
    const parts = Array.from(sidebar!.querySelectorAll("nav, hr"));
    expect(parts.map((part) => part.getAttribute("aria-label") ?? part.tagName)).toEqual([
      "paris-01",
      "HR",
      "Organization",
    ]);
  });

  it("marks the page being shown, and only it: not the Overview, not Installations", () => {
    pathname = `/installations/${PARIS.id}/pods`;
    render(shell());
    expect(current()).toEqual(["Pods"]);
  });

  it("marks the Overview on the installation's own page", () => {
    pathname = `/installations/${PARIS.id}`;
    render(shell());
    expect(current()).toEqual(["Overview"]);
  });

  it.each([
    ["the installations list", "/installations"],
    ["the new-installation page", "/installations/new"],
  ])("has no installation group on %s", (_what, path) => {
    pathname = path;
    render(shell());
    expect(sidebarGroups()).toEqual(["Organization"]);
  });

  it("has no installation group when the organization has none", () => {
    pathname = "/installations";
    render(shell(<p>page content</p>, []));
    expect(sidebarGroups()).toEqual(["Organization"]);
  });

  it("has no installation group for a machine the organization cannot see", () => {
    pathname = `/installations/${PARIS.id}/pods`;
    render(shell(<p>page content</p>, [LYON]));
    expect(sidebarGroups()).toEqual(["Organization"]);
  });
});

describe("the numbers in the menu", () => {
  const withCounts = (blockedHosts: number, keys: number): NavInstallation => ({
    ...PARIS,
    attention: { problems: 9, blockedHosts, keys },
  });
  const link = (name: string) =>
    within(screen.getByRole("navigation", { name: "paris-01" })).getByRole("link", { name });

  it("shows how many blocked hosts and keys wait, in words for screen readers", () => {
    pathname = `/installations/${PARIS.id}`;
    render(shell(<p>page content</p>, [withCounts(2, 1)]));
    expect(link("Roles 2 blocked hosts").getAttribute("href")).toBe(
      `/installations/${PARIS.id}/roles`,
    );
    expect(link("Keys & access 1 key needs attention").getAttribute("href")).toBe(
      `/installations/${PARIS.id}/keys`,
    );
    expect(within(link("Roles 2 blocked hosts")).getByText("2")).toBeTruthy();
  });

  it("shows no number when nothing waits", () => {
    pathname = `/installations/${PARIS.id}`;
    render(shell(<p>page content</p>, [withCounts(0, 0)]));
    expect(link("Roles").textContent).toBe("Roles");
    expect(link("Keys & access").textContent).toBe("Keys & access");
  });

  it("leaves the breadcrumb and the other pages without one", () => {
    pathname = `/installations/${PARIS.id}/roles`;
    render(shell(<p>page content</p>, [withCounts(2, 1)]));
    expect(crumbs()).toEqual(["Acme Corp", "paris-01", "Roles"]);
    expect(link("Overview").textContent).toBe("Overview");
    expect(link("Pods").textContent).toBe("Pods");
  });
});

describe("the breadcrumb", () => {
  it("says the organization, the installation and the page", () => {
    pathname = `/installations/${PARIS.id}/pods`;
    render(shell());
    expect(crumbs()).toEqual(["Acme Corp", "paris-01", "Pods"]);
  });

  it("climbs back up to the installation, and does not link the page you are on", () => {
    pathname = `/installations/${PARIS.id}/pods`;
    render(shell());
    expect(within(breadcrumb()).getByRole("link", { name: "paris-01" }).getAttribute("href")).toBe(
      `/installations/${PARIS.id}`,
    );
    expect(within(breadcrumb()).queryByRole("link", { name: "Pods" })).toBeNull();
  });

  it("announces the page you are on as the current one", () => {
    pathname = `/installations/${PARIS.id}/pods`;
    render(shell());
    expect(currentCrumb()).toEqual(["Pods"]);
  });

  it("says only what applies outside an installation, with no empty step", () => {
    pathname = "/audit";
    render(shell());
    expect(crumbs()).toEqual(["Acme Corp", "Audit log"]);
    expect(currentCrumb()).toEqual(["Audit log"]);
  });

  it("names the organization and claims no page on one no menu knows", () => {
    pathname = "/account";
    render(shell());
    expect(crumbs()).toEqual(["Acme Corp"]);
    expect(currentCrumb()).toEqual([]);
    expect(within(breadcrumb()).queryAllByRole("link")).toEqual([]);
  });

  it("says where you are while the page's data is still loading", () => {
    // Its steps come from the chrome's own props and the pathname, never from the page below it.
    pathname = `/installations/${LYON.id}/settings`;
    render(shell(<p>Loading…</p>));
    expect(crumbs()).toEqual(["Acme Corp", "lyon-02", "Settings"]);
  });

  it("agrees with the sidebar about where you are", () => {
    pathname = `/installations/${PARIS.id}/gateway`;
    render(shell());
    expect(crumbs().at(-1)).toBe("Model gateway");
    expect(current()).toEqual(["Model gateway"]);
  });
});

describe("the installation switcher", () => {
  async function openSwitcher() {
    await click(screen.getByRole("button", { name: /switch installation/i }));
    await screen.findByRole("menu");
  }

  it("names the installation whose pages the menu below it shows", () => {
    pathname = `/installations/${PARIS.id}/pods`;
    render(shell());
    expect(
      screen.getByRole("button", { name: "Switch installation, currently paris-01" }),
    ).toBeTruthy();
  });

  it("offers the organization's installations as real links, each to where it lands", async () => {
    pathname = `/installations/${PARIS.id}/pods`;
    render(shell(<p>page content</p>, [PARIS, LYON, LILLE]));
    await openSwitcher();
    expect(
      screen.getAllByRole("menuitem").map((item) => [item.textContent, item.getAttribute("href")]),
    ).toEqual([
      ["paris-01", `/installations/${PARIS.id}/pods`],
      // A machine running chat has no Pods page, so that switch lands on its overview.
      ["lyon-02", `/installations/${LYON.id}`],
      ["lille-04", `/installations/${LILLE.id}/pods`],
    ]);
  });

  it("marks the installation that is open, so the menu still says where the admin is", async () => {
    pathname = `/installations/${PARIS.id}/pods`;
    render(shell(<p>page content</p>, [PARIS, LYON]));
    await openSwitcher();
    expect(screen.getByRole("menuitem", { name: "paris-01" }).getAttribute("aria-current")).toBe(
      "true",
    );
    expect(
      screen.getByRole("menuitem", { name: "lyon-02" }).getAttribute("aria-current"),
    ).toBeNull();
  });

  describe("with an archived installation", () => {
    const OLD: NavInstallation = {
      id: "3e9df5c7-6e0b-4a0f-ba5f-8d4c3b0e2f44",
      name: "old-05",
      mode: "workspaces",
      archived: true,
    };

    it("does not offer it", async () => {
      pathname = `/installations/${PARIS.id}/pods`;
      render(shell(<p>page content</p>, [PARIS, OLD, LYON]));
      await openSwitcher();
      expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
        "paris-01",
        "lyon-02",
      ]);
    });

    it("is an inert label when the only other installation is archived", () => {
      pathname = `/installations/${PARIS.id}/pods`;
      const { container } = render(shell(<p>page content</p>, [PARIS, OLD]));
      expect(container.querySelector("aside")!.querySelector("button")).toBeNull();
    });

    it("still names it and its pages while you are on them, and leads back to the others", async () => {
      pathname = `/installations/${OLD.id}/history`;
      render(shell(<p>page content</p>, [PARIS, OLD]));
      expect(crumbs()).toEqual(["Acme Corp", "old-05", "History"]);
      expect(current()).toEqual(["History"]);
      await openSwitcher();
      expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["paris-01"]);
    });
  });

  it("is an inert label with one installation: no menu, and no chevron promising one", () => {
    pathname = `/installations/${PARIS.id}/pods`;
    const { container } = render(shell(<p>page content</p>, [PARIS]));
    // The header's breadcrumb names the machine too, so ask the sidebar, not the whole page.
    const sidebar = container.querySelector("aside")!;
    expect(within(sidebar).getByText("paris-01")).toBeTruthy();
    // Nothing to click in the whole sidebar, so no chevron either: it lives in the trigger.
    expect(sidebar.querySelector("button")).toBeNull();
  });

  it("sits at the top of the installation's group, above that machine's pages", () => {
    pathname = `/installations/${PARIS.id}/pods`;
    const { container } = render(shell());
    const sidebar = container.querySelector("aside");
    const parts = Array.from(sidebar!.querySelectorAll("button, nav, hr"));
    expect(parts.map((part) => part.getAttribute("aria-label") ?? part.tagName)).toEqual([
      "Switch installation, currently paris-01",
      "paris-01",
      "HR",
      "Organization",
    ]);
  });

  it("is not there at all when the organization has no installation", () => {
    pathname = "/installations";
    const { container } = render(shell(<p>page content</p>, []));
    expect(container.querySelector("aside")!.querySelector("button")).toBeNull();
  });

  it("opens from the keyboard, and shows a focus ring when focused that way", async () => {
    pathname = `/installations/${PARIS.id}/pods`;
    render(shell());
    const trigger = screen.getByRole("button", { name: /switch installation/i });
    expect(trigger.className).toContain("focus-visible:ring");
    await act(async () => {
      trigger.focus();
      fireEvent.keyDown(trigger, { key: "ArrowDown" });
      fireEvent.keyUp(trigger, { key: "ArrowDown" });
    });
    expect(await screen.findByRole("menu")).toBeTruthy();
  });
});

describe("user menu", () => {
  async function openMenu() {
    render(shell());
    await click(screen.getByRole("button", { name: /account menu/i }));
    await screen.findByRole("menu"); // the popup mounts a moment after the click
  }

  it("has an Account link and a Log out item", async () => {
    await openMenu();
    expect(screen.getByRole("menuitem", { name: "Account" }).getAttribute("href")).toBe("/account");
    expect(screen.getByRole("menuitem", { name: "Log out" })).toBeTruthy();
  });

  it("logs out by posting to /logout", async () => {
    const submit = vi
      .spyOn(HTMLFormElement.prototype, "requestSubmit")
      .mockImplementation(() => {});
    await openMenu();
    await click(screen.getByRole("menuitem", { name: "Log out" }));
    expect(submit).toHaveBeenCalledOnce();
    const form = submit.mock.contexts[0] as HTMLFormElement;
    expect(form.getAttribute("action")).toBe("/logout");
    expect(form.method).toBe("post");
    submit.mockRestore();
  });

  it("logs out from the keyboard too (Enter on the focused item)", async () => {
    const submit = vi
      .spyOn(HTMLFormElement.prototype, "requestSubmit")
      .mockImplementation(() => {});
    await openMenu();
    const item = screen.getByRole("menuitem", { name: "Log out" });
    await act(async () => {
      item.focus();
      fireEvent.keyDown(item, { key: "Enter" });
      fireEvent.keyUp(item, { key: "Enter" });
    });
    expect(submit).toHaveBeenCalledOnce();
    submit.mockRestore();
  });

  it("switches to dark mode and remembers it", async () => {
    await openMenu();
    await click(screen.getByRole("menuitemradio", { name: "Dark" }));
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe("dark");
  });

  it("shows the saved theme as selected", async () => {
    window.localStorage.setItem(THEME_STORAGE_KEY, "dark");
    await openMenu();
    expect(screen.getByRole("menuitemradio", { name: "Dark" }).getAttribute("aria-checked")).toBe(
      "true",
    );
    expect(screen.getByRole("menuitemradio", { name: "Light" }).getAttribute("aria-checked")).toBe(
      "false",
    );
  });

  it("closes with Escape", async () => {
    await openMenu();
    await act(async () => {
      fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    });
    expect(screen.queryByRole("menu")).toBeNull();
  });
});

describe("following the operating system", () => {
  function fakeMedia() {
    const listeners = new Set<() => void>();
    const query = {
      matches: false,
      addEventListener: (_: string, fn: () => void) => listeners.add(fn),
      removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
    };
    window.matchMedia = (() => query) as unknown as typeof window.matchMedia;
    return {
      switchTo(dark: boolean) {
        query.matches = dark;
        listeners.forEach((fn) => fn());
      },
      listeners,
    };
  }

  it("switches the page when the OS changes and the theme is system", () => {
    const os = fakeMedia();
    render(shell());
    act(() => os.switchTo(true));
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    act(() => os.switchTo(false));
    expect(document.documentElement.classList.contains("dark")).toBe(false);
  });

  it("ignores the OS when a theme was chosen explicitly", () => {
    const os = fakeMedia();
    window.localStorage.setItem(THEME_STORAGE_KEY, "light");
    render(shell());
    act(() => os.switchTo(true));
    expect(document.documentElement.classList.contains("dark")).toBe(false);
  });

  it("stops listening when the shell goes away", () => {
    const os = fakeMedia();
    const { unmount } = render(shell());
    expect(os.listeners.size).toBe(1);
    unmount();
    expect(os.listeners.size).toBe(0);
  });
});

describe("mobile navigation", () => {
  it("opens the sidebar as a dialog from a labelled button", async () => {
    render(shell());
    await click(screen.getByRole("button", { name: "Open navigation" }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("link", { name: "Audit log" }).getAttribute("href")).toBe(
      "/audit",
    );
    expect(within(dialog).queryByRole("link", { name: "Members" })).toBeNull();
  });

  it("shows both groups, so the phone menu is the sidebar", async () => {
    pathname = `/installations/${PARIS.id}/roles`;
    render(shell());
    await click(screen.getByRole("button", { name: "Open navigation" }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("link", { name: "Roles" }).getAttribute("aria-current")).toBe(
      "page",
    );
    expect(within(dialog).getByRole("link", { name: "Installations" }).getAttribute("href")).toBe(
      "/installations",
    );
  });

  it("closes when a link is chosen", async () => {
    render(shell());
    await click(screen.getByRole("button", { name: "Open navigation" }));
    const dialog = screen.getByRole("dialog");
    await click(within(dialog).getByRole("link", { name: "Audit log" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("closes when another installation is chosen from the switcher", async () => {
    pathname = `/installations/${PARIS.id}/pods`;
    render(shell());
    await click(screen.getByRole("button", { name: "Open navigation" }));
    const dialog = screen.getByRole("dialog");
    await click(within(dialog).getByRole("button", { name: /switch installation/i }));
    await screen.findByRole("menu");
    await click(screen.getByRole("menuitem", { name: "lyon-02" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("closes with Escape", async () => {
    render(shell());
    await click(screen.getByRole("button", { name: "Open navigation" }));
    await act(async () => {
      fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    });
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("PageHeader", () => {
  it("renders the title as the page's h1, with description and actions", () => {
    render(
      <PageHeader
        title="Installations"
        description="Machines you manage."
        actions={<button>Add</button>}
      />,
    );
    expect(screen.getByRole("heading", { level: 1, name: "Installations" })).toBeTruthy();
    expect(screen.getByText("Machines you manage.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add" })).toBeTruthy();
  });

  it("works with only a title", () => {
    render(<PageHeader title="Audit log" />);
    expect(screen.getByRole("heading", { level: 1, name: "Audit log" })).toBeTruthy();
  });
});

describe("EmptyState", () => {
  it("renders a heading, a description and an action", () => {
    render(
      <EmptyState
        title="No installations yet"
        description="Add your first machine."
        action={<Link href="/installations/new">Add installation</Link>}
      />,
    );
    expect(screen.getByRole("heading", { level: 2, name: "No installations yet" })).toBeTruthy();
    expect(screen.getByText("Add your first machine.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Add installation" }).getAttribute("href")).toBe(
      "/installations/new",
    );
  });

  it("hides a decorative icon from screen readers", () => {
    const { container } = render(<EmptyState title="Empty" icon={<svg data-testid="icon" />} />);
    expect(container.querySelector('[aria-hidden="true"] [data-testid="icon"]')).toBeTruthy();
  });
});
