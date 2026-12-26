// The shared workspace fixtures in `contract/workspace/` against the zod schema. The agent's
// validator reads the same files (agent/test_workspace_contract.py), so the two cannot drift apart.
import { describe, expect, it } from "vitest";

import { listFixtures, readJsonFixture } from "@/lib/render/golden.test-helper";

import { workspaceSettingsSchema } from "./workspace";

describe("workspace fixtures", () => {
  it.each(listFixtures("workspace/valid/"))("accepts valid/%s", (file) => {
    const result = workspaceSettingsSchema.safeParse(readJsonFixture(`workspace/valid/${file}`));
    expect(result.error?.issues ?? []).toEqual([]);
  });

  it.each(listFixtures("workspace/invalid/"))("rejects invalid/%s", (file) => {
    expect(
      workspaceSettingsSchema.safeParse(readJsonFixture(`workspace/invalid/${file}`)).success,
    ).toBe(false);
  });
});
