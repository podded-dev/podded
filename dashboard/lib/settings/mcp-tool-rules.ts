import type { McpToolRule, McpToolSetting, Role } from "@/lib/contracts";
import type { McpServer } from "@/lib/tool-catalog";

// A role's rules for the tools of its MCP servers (`mcpTools`, #348, ADR 21), as the role form shows
// and changes them. A rule is a default and its exceptions; the form shows one setting per tool.

/** The rule a server has before anyone wrote one: every tool is allowed. */
export const NO_RULE: McpToolRule = { default: "allow", except: [] };

const opposite = (setting: McpToolSetting): McpToolSetting =>
  setting === "allow" ? "block" : "allow";

/** Whether `rule` allows or blocks `tool`: its default, or the opposite for an exception. */
export function toolSetting(rule: McpToolRule | undefined, tool: string): McpToolSetting {
  const { default: fallback, except = [] } = rule ?? NO_RULE;
  return except.includes(tool) ? opposite(fallback) : fallback;
}

/** The rule the catalog suggests for a server's tools, or undefined when it knows none of them. */
export function suggestedRule(server: McpServer | undefined): McpToolRule | undefined {
  if (!server?.tools) return undefined;
  const { default: fallback, known } = server.tools;
  return {
    default: fallback,
    except: known.filter((tool) => tool.suggested !== fallback).map((tool) => tool.name),
  };
}

/**
 * The tools to show for a server: the catalog's known ones, in its order, then the rule's
 * exceptions the catalog does not know (a tool the service added, entered by hand).
 */
export function shownTools(rule: McpToolRule | undefined, server: McpServer | undefined): string[] {
  const known = server?.tools?.known.map((tool) => tool.name) ?? [];
  return [...known, ...(rule?.except ?? []).filter((tool) => !known.includes(tool))];
}

/** `rule` with `tool` set to `setting`; every other tool keeps its own. */
export function withToolSetting(
  rule: McpToolRule | undefined,
  tool: string,
  setting: McpToolSetting,
): McpToolRule {
  const { default: fallback, except = [] } = rule ?? NO_RULE;
  if (toolSetting(rule, tool) === setting) return { default: fallback, except: [...except] };
  const others = except.filter((other) => other !== tool);
  return { default: fallback, except: setting === fallback ? others : [...others, tool] };
}

/**
 * `rule` with another default, for the tools not in `shown` and the ones the service adds later.
 * Each tool in `shown` keeps the setting it had.
 */
export function withDefault(
  rule: McpToolRule | undefined,
  fallback: McpToolSetting,
  shown: readonly string[],
): McpToolRule {
  return {
    default: fallback,
    except: shown.filter((tool) => toolSetting(rule, tool) !== fallback),
  };
}

/** The role with `rule` for `server`'s tools, or with none when `rule` is undefined. */
export function withToolRule(role: Role, server: string, rule: McpToolRule | undefined): Role {
  const rules = Object.fromEntries(
    Object.entries(role.mcpTools ?? {}).filter(([name]) => name !== server),
  );
  if (rule) rules[server] = rule;
  // A role without rules saves none, as before there were any.
  const next: Role = { ...role, mcpTools: rules };
  if (Object.keys(rules).length === 0) delete next.mcpTools;
  return next;
}

/** A rule in words ("blocked: a, b; every other tool allowed"), for the review of a settings version. */
export function describeToolRule(rule: McpToolRule | undefined): string {
  const { default: fallback, except = [] } = rule ?? NO_RULE;
  const listed = [...except].sort();
  const word = (setting: McpToolSetting) => (setting === "allow" ? "allowed" : "blocked");
  if (listed.length === 0) return `every tool ${word(fallback)}`;
  return `${word(opposite(fallback))}: ${listed.join(", ")}; every other tool ${word(fallback)}`;
}
