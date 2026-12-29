import { describe, expect, it } from "vitest";

import type { NavInstallation } from "@/lib/installations/nav-installation";

import {
  ORGANIZATION_NAV_ITEMS,
  activeHref,
  breadcrumbTrail,
  currentInstallationId,
  installationNavItems,
  installationSwitchHref,
  isActive,
} from "./nav";

describe("ORGANIZATION_NAV_ITEMS", () => {
  it("lists Installations, GitHub and Audit log, in that order (Members is hidden until it exists)", () => {
    expect(ORGANIZATION_NAV_ITEMS.map((item) => [item.label, item.href])).toEqual([
      ["Installations", "/installations"],
      ["GitHub", "/github"],
      ["Audit log", "/audit"],
    ]);
  });
});

describe("isActive", () => {
  it.each([
    ["/installations", "/installations"],
    ["/installations/", "/installations"],
    ["/installations/new", "/installations"],
    ["/installations/0b6ac2f4/settings", "/installations"],
    ["/audit", "/audit"],
  ])("%s is inside %s", (pathname, href) => {
    expect(isActive(pathname, href)).toBe(true);
  });

  it.each([
    ["/", "/installations"],
    ["/members", "/installations"],
    ["/installations-old", "/installations"],
    ["/installationsX/new", "/installations"],
    ["/audit-log", "/audit"],
    ["/x/installations", "/installations"],
    ["", "/installations"],
  ])("%s is not inside %s", (pathname, href) => {
    expect(isActive(pathname, href)).toBe(false);
  });
});

describe("currentInstallationId", () => {
  it.each([
    ["/installations/0b6ac2f4", "0b6ac2f4"],
    ["/installations/0b6ac2f4/", "0b6ac2f4"],
    ["/installations/0b6ac2f4/pods", "0b6ac2f4"],
    ["/installations/0b6ac2f4/history", "0b6ac2f4"],
  ])("%s is inside installation %s", (pathname, id) => {
    expect(currentInstallationId(pathname)).toBe(id);
  });

  it.each([
    ["/installations"],
    ["/installations/"],
    ["/installations/new"],
    ["/installations/new/"],
    ["/audit"],
    ["/installations-old/0b6ac2f4"],
    ["/installationsX/0b6ac2f4"],
    ["/x/installations/0b6ac2f4"],
    ["/"],
    [""],
  ])("%s is not inside an installation", (pathname) => {
    expect(currentInstallationId(pathname)).toBeNull();
  });
});

describe("installationNavItems", () => {
  const ID = "0b6ac2f4";

  it("offers the pages of a machine running pods, in workspace mode", () => {
    expect(installationNavItems(ID, "workspaces").map((item) => [item.label, item.href])).toEqual([
      ["Overview", `/installations/${ID}`],
      ["Roles", `/installations/${ID}/roles`],
      ["Pods", `/installations/${ID}/pods`],
      ["Previews", `/installations/${ID}/previews`],
      ["Model gateway", `/installations/${ID}/gateway`],
      ["Keys & access", `/installations/${ID}/keys`],
      ["Cost", `/installations/${ID}/cost`],
      ["History", `/installations/${ID}/history`],
    ]);
  });

  it("offers Overview, Settings and History in chat mode", () => {
    expect(installationNavItems(ID, "chat").map((item) => [item.label, item.href])).toEqual([
      ["Overview", `/installations/${ID}`],
      ["Settings", `/installations/${ID}/settings`],
      ["History", `/installations/${ID}/history`],
    ]);
  });

  it("offers only what both modes have for a machine that has not reported", () => {
    expect(installationNavItems(ID, null).map((item) => item.label)).toEqual([
      "Overview",
      "History",
    ]);
  });

  it("builds every href inside the installation it was given", () => {
    const other = "1c7bd3a5";
    expect(
      installationNavItems(other, "workspaces").every((item) =>
        item.href.startsWith(`/installations/${other}`),
      ),
    ).toBe(true);
  });
});

describe("activeHref", () => {
  const ID = "0b6ac2f4";
  const items = (pathname: string) => [
    ...(currentInstallationId(pathname) === ID ? installationNavItems(ID, "workspaces") : []),
    ...ORGANIZATION_NAV_ITEMS,
  ];

  it.each([
    ["/installations", "/installations"],
    ["/installations/new", "/installations"],
    ["/audit", "/audit"],
    // Inside an installation the deepest page wins, so Overview and Installations stay unmarked.
    [`/installations/${ID}`, `/installations/${ID}`],
    [`/installations/${ID}/pods`, `/installations/${ID}/pods`],
    [`/installations/${ID}/history`, `/installations/${ID}/history`],
  ])("marks %s as %s", (pathname, href) => {
    expect(activeHref(pathname, items(pathname))).toBe(href);
  });

  it("marks nothing on a page outside the menu", () => {
    expect(activeHref("/account", ORGANIZATION_NAV_ITEMS)).toBeNull();
  });

  it("marks a page whose installation is not in the menu by its organization page instead", () => {
    // A deep link to an installation the organization cannot see: only the organization's group is there.
    expect(activeHref(`/installations/${ID}/pods`, ORGANIZATION_NAV_ITEMS)).toBe("/installations");
  });
});

describe("breadcrumbTrail", () => {
  const PARIS: NavInstallation = {
    id: "0b6ac2f4",
    name: "paris-01",
    mode: "workspaces",
    archived: false,
  };
  const trail = (pathname: string) => breadcrumbTrail(pathname, "Acme Corp", [PARIS]);
  const ORGANIZATION = { label: "Acme Corp" };

  it("says organization, installation and page inside an installation", () => {
    expect(trail(`/installations/${PARIS.id}/pods`)).toEqual([
      ORGANIZATION,
      { label: "paris-01", href: `/installations/${PARIS.id}` },
      { label: "Pods", current: true },
    ]);
  });

  it("does not link the installation on its own overview: that is the page you are on", () => {
    expect(trail(`/installations/${PARIS.id}`)).toEqual([
      ORGANIZATION,
      { label: "paris-01" },
      { label: "Overview", current: true },
    ]);
  });

  it.each([
    [
      "the installations list",
      "/installations",
      [ORGANIZATION, { label: "Installations", current: true }],
    ],
    ["the audit log", "/audit", [ORGANIZATION, { label: "Audit log", current: true }]],
    // Nothing in either menu: the organization is all the header can say, and it is not a page.
    ["a page outside the menu", "/account", [ORGANIZATION]],
  ])("says where you are on %s", (_what, pathname, expected) => {
    expect(trail(pathname)).toEqual(expected);
  });

  it.each([
    ["the new-installation page", "/installations/new"],
    // A deep link to a machine this organization cannot see: no name to show, so no step for it.
    ["an installation it cannot see", "/installations/1c7bd3a5/pods"],
  ])(
    "climbs back to the nearest page it knows from %s, claiming to be on none",
    (_what, pathname) => {
      expect(trail(pathname)).toEqual([
        ORGANIZATION,
        { label: "Installations", href: "/installations" },
      ]);
    },
  );

  it("never leaves a step empty", () => {
    const everywhere = [
      "/installations",
      "/installations/new",
      "/audit",
      "/account",
      `/installations/${PARIS.id}`,
      `/installations/${PARIS.id}/cost`,
    ];
    expect(
      everywhere.flatMap((pathname) => trail(pathname)).every((crumb) => crumb.label.length > 0),
    ).toBe(true);
  });
});

describe("installationSwitchHref", () => {
  const PARIS: NavInstallation = {
    id: "0b6ac2f4",
    name: "paris-01",
    mode: "workspaces",
    archived: false,
  };
  const lille: NavInstallation = {
    id: "2d8ce4b6",
    name: "lille-04",
    mode: "workspaces",
    archived: false,
  };

  it("keeps the admin on the page they were on when the target has it", () => {
    expect(installationSwitchHref(`/installations/${PARIS.id}/pods`, lille)).toBe(
      `/installations/${lille.id}/pods`,
    );
  });

  it("lands on the target's overview when the target has no such page", () => {
    const lyon: NavInstallation = {
      id: "1c7bd3a5",
      name: "lyon-02",
      mode: "chat",
      archived: false,
    };
    expect(installationSwitchHref(`/installations/${PARIS.id}/pods`, lyon)).toBe(
      `/installations/${lyon.id}`,
    );
  });
  it.each([
    ["the installation's own page", ""],
    ["a trailing slash", "/"],
    ["a page below the menu", "/pods/0f3a"],
  ])("lands on the target's overview from %s", (_what, page) => {
    expect(installationSwitchHref(`/installations/${PARIS.id}${page}`, lille)).toBe(
      `/installations/${lille.id}`,
    );
  });

  it("lands on the target's overview from a page that is inside no installation", () => {
    expect(installationSwitchHref("/audit", lille)).toBe(`/installations/${lille.id}`);
  });
});
