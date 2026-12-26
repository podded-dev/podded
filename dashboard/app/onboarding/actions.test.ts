import { beforeEach, describe, expect, it, vi } from "vitest";

const rpc = vi.fn();
const redirect = vi.fn((to: string): never => {
  throw new Error(`NEXT_REDIRECT:${to}`);
});

vi.mock("@/lib/supabase/server", () => ({ createServerSupabase: async () => ({ rpc }) }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => redirect(to) }));

import { messages } from "../(auth)/form-state";
import { createOrganization } from "./actions";
import { initialOnboardingState } from "./state";

function form(name: string | null) {
  const data = new FormData();
  if (name !== null) data.set("name", name);
  return data;
}

beforeEach(() => {
  rpc.mockReset();
  redirect.mockClear();
});

describe("createOrganization", () => {
  it("creates the organization with the database function and lands on /installations", async () => {
    rpc.mockResolvedValue({ data: "0b6ac2f4-3b7e-4d7c-8d2c-5a1f0e7b9c11", error: null });
    await expect(createOrganization(initialOnboardingState, form("  Acme Corp "))).rejects.toThrow(
      "NEXT_REDIRECT:/installations",
    );
    expect(rpc).toHaveBeenCalledOnce();
    expect(rpc).toHaveBeenCalledWith("create_organization", { org_name: "Acme Corp" });
  });

  it("shows the field error and never calls the database for an invalid name", async () => {
    const state = await createOrganization(initialOnboardingState, form("x"));
    expect(state).toEqual({
      status: "error",
      fieldErrors: { name: ["Use at least 2 characters."] },
      values: { name: "x" },
    });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("asks for a name when the field is missing", async () => {
    const state = await createOrganization(initialOnboardingState, form(null));
    expect(state.fieldErrors?.name).toEqual(["Enter a name for your organization."]);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("keeps what the user typed when the database refuses the name", async () => {
    rpc.mockResolvedValue({ data: null, error: { code: "23514", message: "raw db text" } });
    const state = await createOrganization(initialOnboardingState, form("Acme Corp"));
    expect(state.status).toBe("error");
    expect(state.fieldErrors?.name).toEqual(["Use 2 to 60 characters."]);
    expect(state.values).toEqual({ name: "Acme Corp" });
    expect(JSON.stringify(state)).not.toContain("raw db text");
  });

  it("sends a visitor whose session has ended to /login", async () => {
    rpc.mockResolvedValue({ data: null, error: { code: "28000", message: "not logged in" } });
    await expect(createOrganization(initialOnboardingState, form("Acme Corp"))).rejects.toThrow(
      "NEXT_REDIRECT:/login",
    );
  });

  it("sends a visitor whose session has expired to /login (the request then runs as anon)", async () => {
    // With an expired or missing session the database role is anon, which may not call the
    // function at all: Postgres answers "permission denied" (42501), not "not logged in" (28000).
    rpc.mockResolvedValue({
      data: null,
      error: { code: "42501", message: "permission denied for function" },
    });
    await expect(createOrganization(initialOnboardingState, form("Acme Corp"))).rejects.toThrow(
      "NEXT_REDIRECT:/login",
    );
  });

  it("gives a plain message, and keeps the name, when something else goes wrong", async () => {
    rpc.mockResolvedValue({
      data: null,
      error: { code: "08006", message: "connection refused 10.0.0.5" },
    });
    const state = await createOrganization(initialOnboardingState, form("Acme Corp"));
    expect(state).toEqual({
      status: "error",
      message: messages.unavailable,
      values: { name: "Acme Corp" },
    });
    expect(JSON.stringify(state)).not.toContain("10.0.0.5");
  });

  it("survives a thrown error without leaking it", async () => {
    rpc.mockRejectedValue(new Error("fetch failed: 10.0.0.5"));
    const state = await createOrganization(initialOnboardingState, form("Acme Corp"));
    expect(state.message).toBe(messages.unavailable);
    expect(JSON.stringify(state)).not.toContain("10.0.0.5");
  });

  it("a double submit asks the database twice and both land on the same page", async () => {
    // The database returns the existing organization to the second call (tested in SQL).
    rpc.mockResolvedValue({ data: "0b6ac2f4-3b7e-4d7c-8d2c-5a1f0e7b9c11", error: null });
    const submit = () => createOrganization(initialOnboardingState, form("Acme Corp"));
    await Promise.all([
      expect(submit()).rejects.toThrow("NEXT_REDIRECT:/installations"),
      expect(submit()).rejects.toThrow("NEXT_REDIRECT:/installations"),
    ]);
  });
});
