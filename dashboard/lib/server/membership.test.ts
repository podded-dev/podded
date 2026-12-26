import { beforeEach, describe, expect, it, vi } from "vitest";

const maybeSingle = vi.fn();
const chain: Record<string, unknown> = {};
for (const method of ["select", "eq", "order", "limit"]) chain[method] = vi.fn(() => chain);
chain.maybeSingle = maybeSingle;
const from = vi.fn(() => chain);

const redirect = vi.fn((to: string): never => {
  throw new Error(`NEXT_REDIRECT:${to}`);
});

vi.mock("@/lib/supabase/server", () => ({ createServerSupabase: async () => ({ from }) }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => redirect(to) }));

import { getMembership, requireMembership } from "./membership";

const ORG = "0b6ac2f4-3b7e-4d7c-8d2c-5a1f0e7b9c11";

beforeEach(() => {
  maybeSingle.mockReset();
  redirect.mockClear();
  from.mockClear();
});

describe("getMembership", () => {
  it("returns the organization and the role of the user", async () => {
    maybeSingle.mockResolvedValue({
      data: { role: "owner", organizations: { id: ORG, name: "Acme Corp" } },
      error: null,
    });
    await expect(getMembership("user-1")).resolves.toEqual({
      organizationId: ORG,
      organizationName: "Acme Corp",
      role: "owner",
    });
  });

  it("only looks at the user's own memberships, oldest first", async () => {
    maybeSingle.mockResolvedValue({ data: null, error: null });
    await getMembership("user-1");
    expect(from).toHaveBeenCalledWith("memberships");
    expect(chain.eq).toHaveBeenCalledWith("user_id", "user-1");
    expect(chain.order).toHaveBeenCalledWith("created_at", { ascending: true });
    expect(chain.limit).toHaveBeenCalledWith(1);
  });

  it("returns null for a user who has no organization yet", async () => {
    maybeSingle.mockResolvedValue({ data: null, error: null });
    await expect(getMembership("user-1")).resolves.toBeNull();
  });

  it("throws, instead of reporting 'no organization', when the lookup fails", async () => {
    // Treating an outage as "no membership" would send an existing user to onboarding.
    maybeSingle.mockResolvedValue({
      data: null,
      error: { message: "connection refused 10.0.0.5" },
    });
    const failure = getMembership("user-1");
    await expect(failure).rejects.toThrow("Could not load your organization.");
    await expect(failure).rejects.not.toThrow(/10\.0\.0\.5/);
  });

  it("throws when the data is not the shape we expect", async () => {
    maybeSingle.mockResolvedValue({
      data: { role: "superuser", organizations: null },
      error: null,
    });
    await expect(getMembership("user-1")).rejects.toThrow("Could not load your organization.");
  });
});

describe("requireMembership", () => {
  it("returns the membership", async () => {
    maybeSingle.mockResolvedValue({
      data: { role: "admin", organizations: { id: ORG, name: "Acme Corp" } },
      error: null,
    });
    await expect(requireMembership("user-1")).resolves.toMatchObject({ role: "admin" });
    expect(redirect).not.toHaveBeenCalled();
  });

  it("sends a user without an organization to /onboarding", async () => {
    maybeSingle.mockResolvedValue({ data: null, error: null });
    await expect(requireMembership("user-1")).rejects.toThrow("NEXT_REDIRECT:/onboarding");
  });
});
