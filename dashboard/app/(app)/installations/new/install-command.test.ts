import { describe, expect, it } from "vitest";

import {
  ADDRESS_PLACEHOLDER,
  DOWNLOAD_COMMAND_TEMPLATE,
  INSTALL_COMMAND_TEMPLATE,
  RUN_DOWNLOADED_COMMAND_TEMPLATE,
  TOKEN_PLACEHOLDER,
  buildInstallCommand,
  buildReadFirstCommands,
} from "./install-command";

describe("buildInstallCommand", () => {
  const URL = "https://dashboard.example.com";

  it("fetches the script from the dashboard and passes it the token, with no dashboard url", () => {
    const token = "enr_" + "A".repeat(43);
    expect(buildInstallCommand(token, URL)).toBe(
      `curl -fsSL ${URL}/install.sh | sudo bash -s -- --agent-token ${token}`,
    );
    expect(buildInstallCommand(token, URL)).not.toContain("--dashboard-url");
  });

  it("drops a trailing slash from the address", () => {
    expect(buildInstallCommand("enr_x", `${URL}/`)).toBe(
      `curl -fsSL ${URL}/install.sh | sudo bash -s -- --agent-token enr_x`,
    );
  });

  it("shows a local development address as it is (the agent accepts plain http for localhost)", () => {
    expect(buildInstallCommand("enr_x", "http://localhost:3000")).toBe(
      "curl -fsSL http://localhost:3000/install.sh | sudo bash -s -- --agent-token enr_x",
    );
  });

  it("keeps each command in one constant, with the token and address marked by placeholders", () => {
    expect(INSTALL_COMMAND_TEMPLATE.split(TOKEN_PLACEHOLDER)).toHaveLength(2);
    expect(INSTALL_COMMAND_TEMPLATE.split(ADDRESS_PLACEHOLDER)).toHaveLength(2);
    expect(DOWNLOAD_COMMAND_TEMPLATE.split(ADDRESS_PLACEHOLDER)).toHaveLength(2);
    expect(RUN_DOWNLOADED_COMMAND_TEMPLATE.split(TOKEN_PLACEHOLDER)).toHaveLength(2);
    const { download, run } = buildReadFirstCommands("enr_x", URL);
    for (const command of [buildInstallCommand("enr_x", URL), download, run]) {
      expect(command).not.toContain(TOKEN_PLACEHOLDER);
      expect(command).not.toContain(ADDRESS_PLACEHOLDER);
    }
  });

  it("treats the token as plain text, not as a replacement pattern", () => {
    // String.replace gives "$&" and "$1" a meaning; a token never has them, but nothing may rely on that.
    expect(buildInstallCommand("enr_$&_$1_$$", URL)).toBe(
      `curl -fsSL ${URL}/install.sh | sudo bash -s -- --agent-token enr_$&_$1_$$`,
    );
  });

  it("never reads a placeholder inside the address or the token", () => {
    expect(buildInstallCommand("enr_<address>", "http://h/<token>")).toBe(
      "curl -fsSL http://h/<token>/install.sh | sudo bash -s -- --agent-token enr_<address>",
    );
  });
});

describe("buildReadFirstCommands", () => {
  it("downloads the script, then runs the downloaded file with the token", () => {
    expect(buildReadFirstCommands("enr_x", "https://dashboard.example.com/")).toEqual({
      download: "curl -fsSL https://dashboard.example.com/install.sh -o install.sh",
      run: "sudo bash install.sh --agent-token enr_x",
    });
  });

  it("shows a local development address as it is", () => {
    expect(buildReadFirstCommands("enr_x", "http://localhost:3000")).toEqual({
      download: "curl -fsSL http://localhost:3000/install.sh -o install.sh",
      run: "sudo bash install.sh --agent-token enr_x",
    });
  });
});
