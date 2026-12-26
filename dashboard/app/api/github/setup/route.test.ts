import { beforeEach, describe, expect, it, vi } from "vitest";

const USER = "7b1f2c3d-4e5f-4a6b-8c9d-0e1f2a3b4c5d";

let user: { id: string } | null = { id: USER };
vi.mock("@/lib/supabase/server", () => ({
  createServerSupabase: async () => ({ auth: { getUser: async () => ({ data: { user } }) } }),
}));

const completeGitHubConnect = vi.fn();
vi.mock("@/lib/server/github-connect", async () => {
  const actual = await vi.importActual<typeof import("@/lib/server/github-connect")>(
    "@/lib/server/github-connect",
  );
  return {
    ...actual,
    completeGitHubConnect: (...args: unknown[]) => completeGitHubConnect(...args),
  };
});

import { GitHubConnectError } from "@/lib/server/github-connect";

import { GET } from "./route";

const SITE = "https://dashboard.example.test";

async function call(query: string) {
  const response = await GET(new Request(`http://evil.example/api/github/setup${query}`));
  return response.headers.get("location");
}

beforeEach(() => {
  user = { id: USER };
  completeGitHubConnect.mockReset().mockResolvedValue({ alreadyConnected: false });
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:54321");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon");
  vi.stubEnv("NEXT_PUBLIC_SITE_URL", SITE);
});

describe("GET /api/github/setup", () => {
  it("links the installation for the logged-in user and says so (on the site URL, not the Host)", async () => {
    const location = await call("?installation_id=42&setup_action=install&code=c0de&state=s1");
    expect(completeGitHubConnect).toHaveBeenCalledWith({
      userId: USER,
      state: "s1",
      code: "c0de",
      installationId: 42,
    });
    expect(location).toBe(`${SITE}/github?connected=1`);
  });

  it("shows the refusal when the connect is refused (a forged installation_id)", async () => {
    completeGitHubConnect.mockRejectedValue(new GitHubConnectError("not_yours"));
    expect(await call("?installation_id=42&code=c&state=s")).toBe(`${SITE}/github?error=not_yours`);
  });

  it("shows the refusal of a reused or unknown state", async () => {
    completeGitHubConnect.mockRejectedValue(new GitHubConnectError("invalid_state"));
    expect(await call("?installation_id=42&code=c&state=s")).toBe(
      `${SITE}/github?error=invalid_state`,
    );
  });

  it("refuses a callback with no state without looking further", async () => {
    expect(await call("?installation_id=42&setup_action=install&code=c")).toBe(
      `${SITE}/github?error=invalid_state`,
    );
    expect(completeGitHubConnect).not.toHaveBeenCalled();
  });

  it("does nothing for a configuration change made on GitHub (update with no state)", async () => {
    expect(await call("?installation_id=42&setup_action=update")).toBe(`${SITE}/github`);
    expect(completeGitHubConnect).not.toHaveBeenCalled();
  });

  it.each(["abc", "0", "-1", "1e3", "12345678901234567"])(
    "refuses an installation_id that is not one (%s)",
    async (id) => {
      expect(await call(`?installation_id=${id}&code=c&state=s`)).toBe(
        `${SITE}/github?error=not_yours`,
      );
      expect(completeGitHubConnect).not.toHaveBeenCalled();
    },
  );

  it("says it was cancelled when the user refuses on GitHub", async () => {
    expect(await call("?error=access_denied&state=s")).toBe(`${SITE}/github?error=cancelled`);
    expect(completeGitHubConnect).not.toHaveBeenCalled();
  });

  it("sends a logged-out visitor to /login and links nothing", async () => {
    user = null;
    expect(await call("?installation_id=42&code=c&state=s")).toBe(`${SITE}/login`);
    expect(completeGitHubConnect).not.toHaveBeenCalled();
  });

  it("does not leak an unexpected error", async () => {
    completeGitHubConnect.mockRejectedValue(new Error("connect ECONNREFUSED 10.0.0.5:5432"));
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await call("?installation_id=42&code=c&state=s")).toBe(`${SITE}/github?error=failed`);
    expect(JSON.stringify(spy.mock.calls)).not.toContain("ECONNREFUSED");
    spy.mockRestore();
  });
});
