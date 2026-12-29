import {
  Banknote,
  Boxes,
  Eye,
  GitPullRequest,
  History,
  KeyRound,
  LayoutDashboard,
  Route,
  ScrollText,
  Server,
  Settings,
  Shield,
  type LucideIcon,
} from "lucide-react";

import type { InstallationMode } from "@/lib/contracts";
import type { AttentionCounts } from "@/lib/installations/attention";
import type { NavInstallation } from "@/lib/installations/nav-installation";

export type NavItem = {
  label: string;
  href: string;
  icon: LucideIcon;
  /** How many things wait for someone on that page, and what they are; absent when none do. */
  waiting?: { count: number; label: string };
};

/** The organization's own pages: the group every page of the dashboard shows. */
export const ORGANIZATION_NAV_ITEMS: readonly NavItem[] = [
  { label: "Installations", href: "/installations", icon: Server },
  { label: "GitHub", href: "/github", icon: GitPullRequest },
  { label: "Audit log", href: "/audit", icon: ScrollText },
];

/** True for the item's own page and anything below it ("/installations/new"), not look-alikes. */
export function isActive(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}

/** Where an installation's own pages live; the list and its one child page are not inside one. */
const INSTALLATION_PATH = /^\/installations\/([^/]+)(\/.*)?$/;
const NEW_INSTALLATION_SEGMENT = "new";

/**
 * The installation the pathname is inside, or null on the list, on the new-installation page and
 * anywhere else. Whether that id is one of the organization's is for the caller to decide.
 */
export function currentInstallationId(pathname: string): string | null {
  const id = INSTALLATION_PATH.exec(pathname)?.[1];
  if (id === undefined || id === NEW_INSTALLATION_SEGMENT) return null;
  return id;
}

/** An installation's own page, and the root every one of its other pages hangs off. */
const overviewHref = (installationId: string) => `/installations/${installationId}`;

/**
 * The pages of one installation, for its sidebar group. What a machine has depends on its mode:
 * one running pods has Roles, Pods, Previews, Model gateway, Keys & access and Cost where a chat
 * one has Settings. A machine that has not reported (null) has neither yet, only what every
 * installation has. `attention` puts a number on Roles and Keys & access while something waits there.
 */
export function installationNavItems(
  installationId: string,
  mode: InstallationMode | null,
  attention?: AttentionCounts,
): readonly NavItem[] {
  const at = (path: string) => `${overviewHref(installationId)}${path}`;
  const overview: NavItem = {
    label: "Overview",
    href: overviewHref(installationId),
    icon: LayoutDashboard,
  };
  const history: NavItem = { label: "History", href: at("/history"), icon: History };

  const hosts = attention?.blockedHosts ?? 0;
  const keys = attention?.keys ?? 0;

  if (mode === "workspaces")
    return [
      overview,
      {
        label: "Roles",
        href: at("/roles"),
        icon: Shield,
        ...waiting(hosts, hosts === 1 ? "blocked host" : "blocked hosts"),
      },
      { label: "Pods", href: at("/pods"), icon: Boxes },
      { label: "Previews", href: at("/previews"), icon: Eye },
      { label: "Model gateway", href: at("/gateway"), icon: Route },
      {
        label: "Keys & access",
        href: at("/keys"),
        icon: KeyRound,
        ...waiting(keys, keys === 1 ? "key needs attention" : "keys need attention"),
      },
      { label: "Cost", href: at("/cost"), icon: Banknote },
      history,
    ];
  if (mode === null) return [overview, history];
  return [overview, { label: "Settings", href: at("/settings"), icon: Settings }, history];
}

const waiting = (count: number, what: string): Pick<NavItem, "waiting"> =>
  count > 0 ? { waiting: { count, label: `${count} ${what}` } } : {};

/**
 * The one link to mark as the current page across the whole menu: the deepest item the pathname is
 * inside. Without this the installation's Overview, whose href every one of its pages starts with,
 * would be marked on all of them, and so would Installations.
 *
 * Every href the pathname is inside is a prefix of it, so the longest of them is the deepest.
 */
export function activeHref(pathname: string, items: readonly NavItem[]): string | null {
  let current: string | null = null;
  for (const { href } of items)
    if (isActive(pathname, href) && href.length > (current?.length ?? -1)) current = href;
  return current;
}

/** Where the admin is, resolved once from the pathname: what the chrome renders itself from. */
export type NavState = {
  /** The installation the admin is inside, if the pathname names one the organization has. */
  installation: NavInstallation | null;
  /** That installation's pages, empty outside one. */
  installationItems: readonly NavItem[];
  /** The one page of the menu the pathname is inside, null on a page no menu knows. */
  currentItem: NavItem | null;
};

/**
 * The sidebar and the breadcrumb both say where the admin is, and say it from this: an id in the
 * pathname matched against the organization's installations, that machine's own menu, and the one
 * current page across both groups. Deriving it here is what keeps the two from disagreeing.
 *
 * An id that is not one of the organization's installations resolves to no installation: there is
 * no name to show and no menu to build, exactly as on the list itself.
 */
export function resolveNav(pathname: string, installations: readonly NavInstallation[]): NavState {
  const installationId = currentInstallationId(pathname);
  const installation = installations.find((candidate) => candidate.id === installationId) ?? null;
  const installationItems = installation
    ? installationNavItems(installation.id, installation.mode, installation.attention)
    : [];
  const items = [...installationItems, ...ORGANIZATION_NAV_ITEMS];
  const current = activeHref(pathname, items);
  const currentItem = items.find((item) => item.href === current) ?? null;
  return { installation, installationItems, currentItem };
}

/** One step of the breadcrumb: a link up, the page you are on (`current`), or neither. */
export type Crumb = { label: string; href?: string; current?: true };

/**
 * Where the admin is, as the header says it: organization / installation / page. Built from the
 * same state the sidebar renders from, so the two can never disagree.
 *
 * A step is dropped rather than left empty: outside an installation there is no installation step,
 * and on a page no menu knows (the account page) the organization is the whole trail. The
 * organization names the account and is never a link, having no page of its own.
 *
 * Only the page the admin is actually on is announced as current, and nothing links to it. A page
 * the menu only contains, such as the new-installation page, therefore ends the trail with a link
 * up to the page it is under rather than a claim to be on it.
 */
export function breadcrumbTrail(
  pathname: string,
  organizationName: string,
  installations: readonly NavInstallation[],
): readonly Crumb[] {
  const here = pathname.replace(/\/$/, "");
  const { installation, currentItem } = resolveNav(pathname, installations);
  const step = ({ label, href }: { label: string; href: string }): Crumb =>
    href === here ? { label, current: true } : { label, href };

  const trail: Crumb[] = [{ label: organizationName }];
  if (installation) {
    const href = overviewHref(installation.id);
    // On the overview the name stands for the page below it, so there it is a label, not a link.
    trail.push(href === here ? { label: installation.name } : { label: installation.name, href });
  }
  if (currentItem) trail.push(step(currentItem));
  return trail;
}

/**
 * Where picking `target` in the switcher lands: the same page of the target when the target has
 * that page, so "pods of this machine" becomes "pods of that machine" in one click, and its
 * overview when it does not, so a switch from a page the target's mode has no equivalent of
 * (Pods, on a machine running chat) still arrives somewhere rather than at a missing page. A page
 * below the menu, belonging to one machine's own pod or role, is nothing the target has either.
 */
export function installationSwitchHref(pathname: string, target: NavInstallation): string {
  const overview = overviewHref(target.id);
  const currentId = currentInstallationId(pathname);
  if (currentId === null) return overview;

  const href = `${overview}${pathname.slice(overviewHref(currentId).length)}`;
  return installationNavItems(target.id, target.mode).some((item) => item.href === href)
    ? href
    : overview;
}
