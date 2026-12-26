import { beforeEach, describe, expect, it, vi } from "vitest";

const INSTALLATION = "2d8ce4b6-5d9a-4f9e-8f4e-7c3b2a9d1e33";
const ORG = "0b6ac2f4-3b7e-4d7c-8d2c-5a1f0e7b9c11";
const USER = "7b1f2c3d-4e5f-4a6b-8c9d-0e1f2a3b4c5d";

let installation: { data: unknown; error: unknown } = { data: null, error: null };
let upsertResult: { error: unknown } = { error: null };
const upserts: unknown[] = [];
vi.mock("./admin-client", () => ({
  createAdminClient: () => ({
    from: (table: string) => {
      if (table === "installation_cost_inputs") {
        return {
          upsert: async (row: unknown) => {
            upserts.push(row);
            return upsertResult;
          },
        };
      }
      const chain: Record<string, unknown> = {};
      chain.select = () => chain;
      chain.eq = () => chain;
      chain.maybeSingle = async () => installation;
      return chain;
    },
  }),
}));

// The page's reads use the logged-in user's session, which only a request has.
vi.mock("@/lib/supabase/server", () => ({ createServerSupabase: async () => ({}) }));

const canManageOrg = vi.fn();
vi.mock("./manage-access", () => ({ canManageOrg: (...args: unknown[]) => canManageOrg(...args) }));
const writeAudit = vi.fn();
vi.mock("./audit", () => ({ writeAudit: (...args: unknown[]) => writeAudit(...args) }));

import { CostInputsError, setCostInputs } from "./cost-inputs";

const inputs = {
  claudeSeats: 12,
  claudeSeatPriceUsd: 100,
  modelPrices: { "qwen3-coder": { input: 0.5, output: 1.2 } },
};

beforeEach(() => {
  installation = { data: { org_id: ORG, name: "Server 1", mode: "workspaces" }, error: null };
  upsertResult = { error: null };
  upserts.length = 0;
  canManageOrg.mockReset().mockResolvedValue(true);
  writeAudit.mockReset().mockResolvedValue(undefined);
});

describe("setCostInputs", () => {
  it("stores the seats and prices for an owner or admin and records who did it", async () => {
    await setCostInputs({ userId: USER, installationId: INSTALLATION, inputs });
    expect(upserts).toEqual([
      expect.objectContaining({
        installation_id: INSTALLATION,
        claude_seats: 12,
        claude_seat_price_usd: 100,
        model_prices: inputs.modelPrices,
        updated_by: USER,
      }),
    ]);
    expect(writeAudit.mock.calls[0][0]).toMatchObject({
      orgId: ORG,
      actorUserId: USER,
      action: "cost_inputs.saved",
    });
  });

  it("refuses someone who may not manage the installation, and stores nothing", async () => {
    canManageOrg.mockResolvedValue(false);
    await expect(
      setCostInputs({ userId: USER, installationId: INSTALLATION, inputs }),
    ).rejects.toThrow(CostInputsError);
    expect(upserts).toEqual([]);
  });

  it("refuses an unknown installation the same way, so ids cannot be probed", async () => {
    installation = { data: null, error: null };
    await expect(
      setCostInputs({ userId: USER, installationId: INSTALLATION, inputs }),
    ).rejects.toThrow("You are not allowed to do that.");
  });

  it("refuses a chat installation", async () => {
    installation = { data: { org_id: ORG, name: "Chat", mode: "chat" }, error: null };
    await expect(
      setCostInputs({ userId: USER, installationId: INSTALLATION, inputs }),
    ).rejects.toThrow(CostInputsError);
    expect(upserts).toEqual([]);
  });

  it("says what is wrong with inputs it cannot store, and stores nothing", async () => {
    await expect(
      setCostInputs({
        userId: USER,
        installationId: INSTALLATION,
        inputs: { ...inputs, claudeSeats: -1 },
      }),
    ).rejects.toThrow("The number of seats cannot be negative.");
    expect(upserts).toEqual([]);
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it("does not claim success when the database refused", async () => {
    upsertResult = { error: { message: "boom" } };
    await expect(
      setCostInputs({ userId: USER, installationId: INSTALLATION, inputs }),
    ).rejects.toThrow("Could not save. Try again.");
    expect(writeAudit).not.toHaveBeenCalled();
  });
});
