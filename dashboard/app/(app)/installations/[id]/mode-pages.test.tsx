// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const ID = "0b6ac2f4-3b7e-4d7c-8d2c-5a1f0e7b9c11";

let lastSeenAt: string | null;
function builder(table: string) {
  const chain: Record<string, unknown> = {};
  for (const method of ["select", "eq", "order", "limit"]) chain[method] = () => chain;
  chain.maybeSingle = async () => ({
    data:
      table === "installations"
        ? {
            id: ID,
            name: "paris-01",
            hardware: null,
            mode: null,
            last_seen_at: lastSeenAt,
            pods: null,
          }
        : null,
    error: null,
  });
  return chain;
}
vi.mock("@/lib/supabase/server", () => ({
  createServerSupabase: async () => ({ from: (table: string) => builder(table) }),
}));
vi.mock("@/lib/supabase/require-user", () => ({ requireUser: async () => ({ id: "user" }) }));
vi.mock("@/lib/server/membership", () => ({ requireMembership: async () => ({ role: "owner" }) }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("not found");
  },
  useRouter: () => ({ push: () => {}, refresh: () => {} }),
}));

import CostPage from "./cost/page";
import GatewayPage from "./gateway/page";
import KeysPage from "./keys/page";
import PodsPage from "./pods/page";
import PreviewsPage from "./previews/page";
import RolesPage from "./roles/page";
import SettingsPage from "./settings/page";

type Page = (props: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) => React.ReactNode;

/** Renders what a page streams in: the async content inside its Suspense boundary. */
async function renderPage(Page: Page) {
  const page = Page({
    params: Promise.resolve({ id: ID }),
    searchParams: Promise.resolve({}),
  }) as ReactElement<{
    children: ReactElement<object, (props: object) => Promise<ReactElement>>;
  }>;
  const content = page.props.children;
  render(await content.type(content.props));
}

const WORKSPACE_PAGES: [string, Page][] = [
  ["Roles", RolesPage],
  ["Pods", PodsPage],
  ["Previews", PreviewsPage],
  ["Model gateway", GatewayPage],
  ["Keys & access", KeysPage],
  ["Cost", CostPage],
];

afterEach(cleanup);

describe("the pages that depend on the mode, when the agent reported none", () => {
  it.each([...WORKSPACE_PAGES, ["Settings", SettingsPage] as [string, Page]])(
    "%s says a machine that was never seen has not connected, and claims no mode",
    async (title, Page) => {
      lastSeenAt = null;
      await renderPage(Page);
      expect(screen.getByRole("heading", { name: title })).toBeTruthy();
      expect(screen.getByText(/has not connected yet/)).toBeTruthy();
      expect(screen.queryByText(/runs (chat|workspace) mode/)).toBeNull();
      expect(screen.queryByRole("button")).toBeNull();
    },
  );

  it.each(WORKSPACE_PAGES)(
    "%s says an old agent's machine runs chat mode",
    async (_title, Page) => {
      lastSeenAt = "2026-11-05T11:59:30.000Z";
      await renderPage(Page);
      expect(screen.getByText(/runs chat mode/)).toBeTruthy();
      expect(screen.queryByText(/has not connected yet/)).toBeNull();
    },
  );
});
