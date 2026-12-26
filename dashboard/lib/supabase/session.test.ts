import { NextRequest, NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

type CookieOptions = {
  cookies: {
    getAll: () => { name: string; value: string }[];
    setAll: (
      c: { name: string; value: string; options?: object }[],
      headers?: Record<string, string>,
    ) => void;
  };
};

const getUser = vi.fn();
let capturedOptions: CookieOptions | undefined;
const createServerClient = vi.fn((_url: string, _key: string, options: CookieOptions) => {
  capturedOptions = options;
  return { auth: { getUser } };
});

vi.mock("@supabase/ssr", () => ({
  createServerClient: (url: string, key: string, options: CookieOptions) =>
    createServerClient(url, key, options),
}));

import { redirectWithCookies, updateSession } from "./session";

function request(cookie?: string) {
  return new NextRequest("http://localhost:3000/installations", {
    headers: cookie ? { cookie } : {},
  });
}

describe("updateSession", () => {
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:54321");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon");
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "http://localhost:3000");
    getUser.mockReset();
    createServerClient.mockClear();
    capturedOptions = undefined;
  });

  it("does not call Supabase when there is no session cookie", async () => {
    const { user } = await updateSession(request());
    expect(user).toBeNull();
    expect(createServerClient).not.toHaveBeenCalled();
  });

  it("ignores cookies that are not Supabase session cookies", async () => {
    const { user } = await updateSession(request("theme=dark; other=1"));
    expect(user).toBeNull();
    expect(createServerClient).not.toHaveBeenCalled();
  });

  it("returns the verified user when a session cookie is present", async () => {
    const verified = { id: "u1" };
    getUser.mockResolvedValue({ data: { user: verified } });
    const { user } = await updateSession(request("sb-local-auth-token=abc"));
    expect(user).toBe(verified);
    expect(getUser).toHaveBeenCalledOnce();
  });

  it("returns no user when Supabase rejects the session", async () => {
    getUser.mockResolvedValue({ data: { user: null } });
    const { user } = await updateSession(request("sb-local-auth-token=bad"));
    expect(user).toBeNull();
  });

  it("puts refreshed cookies on the response", async () => {
    getUser.mockImplementation(async () => {
      capturedOptions!.cookies.setAll([{ name: "sb-local-auth-token", value: "fresh" }]);
      return { data: { user: { id: "u1" } } };
    });
    const { response } = await updateSession(request("sb-local-auth-token=old"));
    expect(response.cookies.get("sb-local-auth-token")?.value).toBe("fresh");
  });
});

describe("updateSession cache headers", () => {
  it("copies the no-cache headers Supabase sends with refreshed cookies", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:54321");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon");
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "http://localhost:3000");
    getUser.mockImplementation(async () => {
      capturedOptions!.cookies.setAll([{ name: "sb-local-auth-token", value: "fresh" }], {
        "Cache-Control": "private, no-cache, no-store, must-revalidate, max-age=0",
      });
      return { data: { user: { id: "u1" } } };
    });
    const { response } = await updateSession(request("sb-local-auth-token=old"));
    expect(response.headers.get("cache-control")).toContain("no-store");
  });
});

describe("redirectWithCookies", () => {
  it("keeps the cookies of the response it replaces", () => {
    const from = NextResponse.next();
    from.cookies.set("sb-local-auth-token", "fresh");
    const redirect = redirectWithCookies(new URL("http://localhost:3000/login"), from);
    expect(redirect.status).toBe(307);
    expect(redirect.headers.get("location")).toBe("http://localhost:3000/login");
    expect(redirect.cookies.get("sb-local-auth-token")?.value).toBe("fresh");
  });
});
