// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ID = "0b6ac2f4-3b7e-4d7c-8d2c-5a1f0e7b9c11";

let installation: Record<string, unknown>;
function builder(table: string) {
  const chain: Record<string, unknown> = {};
  for (const method of ["select", "eq", "order", "limit"]) chain[method] = () => chain;
  chain.maybeSingle = async () => ({
    data: table === "installations" ? installation : null,
    error: null,
  });
  chain.then = (resolve: (value: unknown) => unknown) => resolve({ data: [], error: null });
  return chain;
}
vi.mock("@/lib/supabase/server", () => ({
  createServerSupabase: async () => ({ from: (table: string) => builder(table) }),
}));
vi.mock("@/lib/supabase/require-user", () => ({ requireUser: async () => ({ id: "user" }) }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("not found");
  },
  useRouter: () => ({ push: () => {}, refresh: () => {} }),
}));

import InstallationPage from "./page";

/** Renders what the page streams in: the async content inside its Suspense boundary. */
async function renderPage() {
  const page = InstallationPage({
    params: Promise.resolve({ id: ID }),
    searchParams: Promise.resolve({}),
  }) as ReactElement<{
    children: ReactElement<object, (props: object) => Promise<ReactElement>>;
  }>;
  const content = page.props.children;
  render(await content.type(content.props));
}

const heading = (name: string) => screen.queryByRole("heading", { name });

beforeEach(() => {
  installation = {
    id: ID,
    name: "paris-01",
    state: "ok",
    applied_version: null,
    agent_version: "0.10.0",
    chart_version: null,
    last_seen_at: new Date().toISOString(),
    chat_url: null,
    mode: null,
    pods: null,
    release_version: null,
    target_release_version: null,
    target_release_at: null,
    revoked_at: null,
    archived_at: null,
  };
});
afterEach(cleanup);

describe("the installation page, by what the machine reported", () => {
  it.each([
    ["was never seen", "pending", null],
    // Enrolling marks the machine as seen; its first report only comes at the end of the install.
    ["enrolled and is still installing", "connected", new Date().toISOString()],
  ])("shows neither chat nor pods for a machine that %s", async (_what, state, last_seen_at) => {
    Object.assign(installation, { state, last_seen_at });
    await renderPage();
    expect(heading("Chat app")).toBeNull();
    expect(heading("Pods")).toBeNull();
    expect(screen.queryByText(/Sign in as/)).toBeNull();
    expect(screen.getByText(/has not reported yet/)).toBeTruthy();
    expect(screen.getByText("Mode not reported yet")).toBeTruthy();
  });

  it("shows the chat app for a machine that reported chat", async () => {
    installation.mode = "chat";
    await renderPage();
    expect(heading("Chat app")).not.toBeNull();
    expect(heading("Pods")).toBeNull();
    expect(screen.getByText("Chat mode")).toBeTruthy();
  });

  it("shows the pods for a machine that reported workspaces", async () => {
    installation.mode = "workspaces";
    await renderPage();
    expect(heading("Pods")).not.toBeNull();
    expect(heading("Chat app")).toBeNull();
    expect(screen.getByText("Workspace mode")).toBeTruthy();
  });

  it("shows the chat app for an old agent, which reports without a mode", async () => {
    await renderPage();
    expect(heading("Chat app")).not.toBeNull();
    expect(heading("Pods")).toBeNull();
    expect(screen.getByText("Chat mode")).toBeTruthy();
  });
});

describe("revoking, then archiving", () => {
  const actions = () =>
    screen
      .getAllByRole("button")
      .map((button) => button.textContent)
      .filter((name) => name === "Revoke access" || name === "Archive");

  it("offers to revoke an installation that is not, never to archive it", async () => {
    await renderPage();
    expect(actions()).toEqual(["Revoke access"]);
  });

  it("offers to archive it once revoked, and says since when it is", async () => {
    installation.revoked_at = "2026-12-28T09:05:00+00:00";
    await renderPage();
    expect(actions()).toEqual(["Archive"]);
    expect(screen.getByText(/Access revoked on 28 Dec 2026, 09:05 UTC/)).toBeTruthy();
  });

  it("offers neither once archived", async () => {
    installation.revoked_at = "2026-12-28T09:05:00+00:00";
    installation.archived_at = "2026-12-29T10:00:00+00:00";
    await renderPage();
    expect(screen.queryByRole("button", { name: "Revoke access" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Archive" })).toBeNull();
  });
});
