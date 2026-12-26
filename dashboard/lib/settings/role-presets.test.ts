import { describe, expect, it } from "vitest";

import { workspaceSettingsSchema } from "@/lib/contracts";
import { TOOL_CATALOG } from "@/lib/tool-catalog";

import { ROLE_PRESETS } from "./role-presets";

describe("ROLE_PRESETS", () => {
  it("offers a blank role and the Backend and Frontend presets", () => {
    expect(ROLE_PRESETS.map((preset) => preset.label)).toEqual(["Blank", "Backend", "Frontend"]);
  });

  it("are valid roles under the contract, except the blank one's empty name", () => {
    for (const preset of ROLE_PRESETS.filter((p) => p.id !== "blank")) {
      const parsed = workspaceSettingsSchema.safeParse({ roles: [preset.role], pods: [] });
      expect(parsed.success, preset.label).toBe(true);
    }
  });

  it("only use tools from the tool catalog", () => {
    const catalog = new Set(TOOL_CATALOG.map((tool) => tool.alias));
    for (const preset of ROLE_PRESETS) {
      for (const tool of preset.role.tools) expect(catalog.has(tool), tool).toBe(true);
    }
  });

  it("let Claude Code sign in and reach its API, from the hosts spike #144 found", () => {
    for (const preset of ROLE_PRESETS.filter((p) => p.role.tools.includes("claude-code"))) {
      expect(preset.role.egressHosts).toEqual(
        expect.arrayContaining(["api.anthropic.com", "platform.claude.com"]),
      );
    }
  });
});
