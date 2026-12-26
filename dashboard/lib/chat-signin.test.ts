import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { CHAT_ADMIN_LOGIN, CHAT_PASSWORD_COMMAND } from "./chat-signin";

const installer = (file: string) =>
  readFileSync(resolve(__dirname, "../../installer", file), "utf8");

// These facts are shared with the installer. When the installer changes them, this fails: update
// lib/chat-signin.ts so the dashboard does not send testers to a login that no longer exists.
describe("sign-in facts shared with the installer", () => {
  it("shows the login that install.sh creates", () => {
    expect(installer("install.sh")).toContain(`WEBUI_ADMIN_EMAIL="${CHAT_ADMIN_LOGIN}"`);
  });

  it("shows the login that the installer README documents", () => {
    expect(installer("README.md")).toContain(`\`${CHAT_ADMIN_LOGIN}\``);
  });

  it("shows the command that the installer README gives for the first password", () => {
    expect(installer("README.md")).toContain(`\`${CHAT_PASSWORD_COMMAND}\``);
  });

  it("is a command that reads the secret on the machine and does not contain a password", () => {
    expect(CHAT_PASSWORD_COMMAND).toMatch(/^kubectl -n private-ai get secret webui-admin /);
    expect(CHAT_PASSWORD_COMMAND).not.toMatch(/password=|passwd|[A-Za-z0-9]{24,}/);
  });
});
