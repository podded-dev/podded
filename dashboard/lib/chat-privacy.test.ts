import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { settingsResponseSchema, statusRequestSchema } from "@/lib/contracts";

const dashboard = resolve(__dirname, "..");
const source = (path: string) => readFileSync(resolve(dashboard, path), "utf8");
// A valid status report, from the contract's own examples.
const validReport = () =>
  JSON.parse(readFileSync(resolve(dashboard, "../contract/api/status-request-ok.json"), "utf8"));

// The chat address stays on the dashboard, and the chat password never reaches it at all. These
// guard both rules where a change would most easily break them.
describe("the chat address stays on the dashboard", () => {
  it("is not part of what the agent is sent", () => {
    expect(source("lib/server/agent-settings.ts")).not.toMatch(/chat_url|chat.?address/i);
    const settings = { version: 1, settings: { models: {}, groups: [] } };
    expect(settingsResponseSchema.safeParse({ ...settings, chat_url: "http://x" }).success).toBe(
      false,
    );
  });

  it("is the one new thing the agent may report, as an address and nothing else", () => {
    const report = validReport();
    expect(statusRequestSchema.safeParse(report).success).toBe(true);
    const withUrl = { ...report, chat_url: "http://192.168.252.19:30080" };
    expect(statusRequestSchema.safeParse(withUrl).success).toBe(true);
    // Still strict: a neighbour of the address, or an address that is not one, is refused.
    expect(statusRequestSchema.safeParse({ ...withUrl, chat_host: "x" }).success).toBe(false);
    expect(
      statusRequestSchema.safeParse({ ...report, chat_url: "javascript:alert(1)" }).success,
    ).toBe(false);
  });
});

describe("the chat password never reaches the dashboard", () => {
  it("cannot be reported by the agent, in any field", () => {
    const report = validReport();
    for (const field of ["password", "webui_password", "admin_password", "chat_password"]) {
      expect(statusRequestSchema.safeParse({ ...report, [field]: "hunter2" }).success).toBe(false);
    }
  });

  it("has no column in any migration", () => {
    const migrations = resolve(dashboard, "supabase/migrations");
    const sql = readdirSync(migrations)
      .map((file) => readFileSync(resolve(migrations, file), "utf8"))
      .join("\n")
      // Comments may talk about passwords; a column or function argument may not.
      .replace(/--.*$/gm, "");
    expect(sql).not.toMatch(/\b(webui|chat|admin)_?password\b/i);
  });

  it("is not read, stored or logged by the code that stores the chat address", () => {
    for (const file of ["lib/server/agent-status.ts", "lib/server/agent-settings.ts"]) {
      expect(source(file).replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, ""), file).not.toMatch(/password/i);
    }
  });
});
