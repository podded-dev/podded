import { describe, expect, it } from "vitest";

import { type Role, workspaceSettingsSchema } from "@/lib/contracts";
import { MCP_SERVERS, type McpServer } from "@/lib/tool-catalog";

import {
  describeToolRule,
  shownTools,
  suggestedRule,
  toolSetting,
  withDefault,
  withToolRule,
  withToolSetting,
} from "./mcp-tool-rules";

const tracker: McpServer = {
  name: "tracker",
  title: "Tracker",
  url: "https://mcp.tracker.example/mcp",
  host: "mcp.tracker.example",
  token: { label: "API key", createUrl: "https://tracker.example/keys", rights: "Read." },
  tools: {
    default: "block",
    known: [
      { name: "list_issues", suggested: "allow" },
      { name: "create_issue", suggested: "allow" },
      { name: "delete_issue", suggested: "block" },
    ],
  },
};

describe("a role's rule for an MCP server's tools (#348)", () => {
  it("allows every tool while there is no rule", () => {
    expect(toolSetting(undefined, "delete_issue")).toBe("allow");
  });

  it("gives a tool the default, or the opposite when it is an exception", () => {
    const blocking = { default: "allow" as const, except: ["delete_issue"] };
    expect(toolSetting(blocking, "delete_issue")).toBe("block");
    expect(toolSetting(blocking, "a_tool_added_later")).toBe("allow");
    const allowing = { default: "block" as const, except: ["list_issues"] };
    expect(toolSetting(allowing, "list_issues")).toBe("allow");
    expect(toolSetting(allowing, "a_tool_added_later")).toBe("block");
    expect(toolSetting({ default: "block" }, "list_issues")).toBe("block");
  });

  it("suggests the catalog's setting for each known tool and for every other one", () => {
    const rule = suggestedRule(tracker);
    expect(rule).toEqual({ default: "block", except: ["list_issues", "create_issue"] });
    expect(toolSetting(rule, "delete_issue")).toBe("block");
    expect(suggestedRule({ ...tracker, tools: undefined })).toBeUndefined();
    expect(suggestedRule(undefined)).toBeUndefined();
  });

  it("shows the catalog's tools, then the ones only the rule names", () => {
    expect(
      shownTools({ default: "block", except: ["archive_team", "list_issues"] }, tracker),
    ).toEqual(["list_issues", "create_issue", "delete_issue", "archive_team"]);
    expect(shownTools(undefined, undefined)).toEqual([]);
  });

  it("changes one tool and leaves the others", () => {
    const rule = { default: "block" as const, except: ["list_issues", "create_issue"] };
    expect(withToolSetting(rule, "create_issue", "block")).toEqual({
      default: "block",
      except: ["list_issues"],
    });
    expect(withToolSetting(rule, "delete_issue", "allow").except).toEqual([
      "list_issues",
      "create_issue",
      "delete_issue",
    ]);
    // Setting a tool to what it already is changes nothing.
    expect(withToolSetting(rule, "list_issues", "allow")).toEqual(rule);
    expect(withToolSetting(undefined, "delete_issue", "block")).toEqual({
      default: "allow",
      except: ["delete_issue"],
    });
  });

  it("changes the default and keeps what each shown tool had", () => {
    const rule = { default: "block" as const, except: ["list_issues", "create_issue"] };
    const shown = shownTools(rule, tracker);
    const next = withDefault(rule, "allow", shown);
    expect(next).toEqual({ default: "allow", except: ["delete_issue"] });
    for (const tool of shown) expect(toolSetting(next, tool)).toBe(toolSetting(rule, tool));
    expect(toolSetting(next, "a_tool_added_later")).toBe("allow");
  });

  it("puts a rule on a role, and leaves none behind when the last one goes", () => {
    const role: Role = { alias: "backend", repos: [], tools: [], egressHosts: [], mounts: [] };
    const ruled = withToolRule(role, "linear", { default: "block", except: [] });
    expect(ruled.mcpTools).toEqual({ linear: { default: "block", except: [] } });
    expect("mcpTools" in withToolRule(ruled, "linear", undefined)).toBe(false);
  });

  it("says a rule in words", () => {
    expect(describeToolRule(undefined)).toBe("every tool allowed");
    expect(describeToolRule({ default: "block" })).toBe("every tool blocked");
    expect(describeToolRule({ default: "allow", except: ["delete_issue", "create_comment"] })).toBe(
      "blocked: create_comment, delete_issue; every other tool allowed",
    );
    expect(describeToolRule({ default: "block", except: ["list_issues"] })).toBe(
      "allowed: list_issues; every other tool blocked",
    );
  });

  it("suggests, for each server of the catalog, a rule the contract accepts", () => {
    for (const server of MCP_SERVERS) {
      const rule = suggestedRule(server);
      expect(rule).toBeDefined();
      const settings = {
        roles: [
          {
            alias: "backend",
            repos: [],
            tools: [],
            egressHosts: [],
            mounts: [],
            mcpServers: [server.name],
            mcpTools: { [server.name]: rule },
          },
        ],
        pods: [],
      };
      expect(workspaceSettingsSchema.safeParse(settings).error?.issues ?? []).toEqual([]);
    }
  });
});
