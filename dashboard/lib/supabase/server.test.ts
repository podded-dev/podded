import { beforeEach, describe, expect, it, vi } from "vitest";

const order: string[] = [];

vi.mock("next/headers", () => ({
  cookies: async () => {
    order.push("cookies");
    return { getAll: () => [], set: () => {} };
  },
}));
vi.mock("@/lib/env", () => ({
  getPublicEnv: () => {
    order.push("env");
    return {
      NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321",
      NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon",
    };
  },
}));
vi.mock("@supabase/ssr", () => ({ createServerClient: () => ({ auth: {} }) }));

import { createServerSupabase } from "./server";

beforeEach(() => {
  order.length = 0;
});

describe("createServerSupabase", () => {
  it("asks for the request's cookies before it reads the environment", async () => {
    // Reading cookies is what makes Next treat the work as per-request. It has to happen first:
    // `next build` prerenders pages, and with no environment variables (as in CI) reading the
    // environment first throws before Next can skip the request-time part of the page.
    await createServerSupabase();
    expect(order).toEqual(["cookies", "env"]);
  });
});
