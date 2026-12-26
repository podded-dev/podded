import { describe, expect, it } from "vitest";

import { workspaceSettingsSchema } from "@/lib/contracts";

const role = { alias: "backend", repos: [], tools: [], egressHosts: [], mounts: [] };
const gateway = {
  baseUrl: "https://api.together.xyz/v1",
  models: [{ alias: "qwen3-coder", model: "Qwen/Qwen3-Coder" }],
};
const check = (extra: object, withGateway = true) =>
  workspaceSettingsSchema.safeParse({
    roles: [{ ...role, ...extra }],
    pods: [],
    ...(withGateway ? { gateway } : {}),
  });

describe("a role's model limits", () => {
  it("accepts models the gateway offers and a budget", () => {
    expect(
      check({ allowedModels: ["qwen3-coder"], budget: { usd: 10, period: "week" } }).success,
    ).toBe(true);
  });

  it("refuses a model the gateway does not offer, naming it", () => {
    const result = check({ allowedModels: ["gpt-9"] });
    expect(result.success).toBe(false);
    expect(JSON.stringify(result.error?.issues)).toContain(
      'The gateway does not offer \\"gpt-9\\"',
    );
  });

  it("leaves the list alone, as before, when there is no gateway", () => {
    expect(check({ allowedModels: ["gpt-9"] }, false).success).toBe(true);
  });
});
