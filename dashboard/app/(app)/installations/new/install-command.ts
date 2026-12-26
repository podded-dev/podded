/**
 * The commands an administrator runs on the client's machine. The script served by the dashboard at
 * `/install.sh` already carries the dashboard's address, so the commands need only the address to
 * fetch it from and the token.
 */
export const TOKEN_PLACEHOLDER = "<token>";
export const ADDRESS_PLACEHOLDER = "<address>";
export const INSTALL_COMMAND_TEMPLATE = `curl -fsSL ${ADDRESS_PLACEHOLDER}/install.sh | sudo bash -s -- --agent-token ${TOKEN_PLACEHOLDER}`;
export const DOWNLOAD_COMMAND_TEMPLATE = `curl -fsSL ${ADDRESS_PLACEHOLDER}/install.sh -o install.sh`;
export const RUN_DOWNLOADED_COMMAND_TEMPLATE = `sudo bash install.sh --agent-token ${TOKEN_PLACEHOLDER}`;

/** The dashboard address without a trailing slash, so `/install.sh` can follow it. */
function normalizeAddress(address: string): string {
  return address.replace(/\/+$/, "");
}

function fill(template: string, token: string, address: string): string {
  const values: Record<string, string> = {
    [TOKEN_PLACEHOLDER]: token,
    [ADDRESS_PLACEHOLDER]: normalizeAddress(address),
  };
  // One pass with a function replacement: a value that looks like a placeholder, or like a
  // "$&" pattern, is never read again.
  return template.replace(
    /<token>|<address>/g,
    (placeholder) => values[placeholder] ?? placeholder,
  );
}

/** Fetch the script and run it in one line. */
export function buildInstallCommand(token: string, address: string): string {
  return fill(INSTALL_COMMAND_TEMPLATE, token, address);
}

/** The "read it first" alternative: download the script, read it, then run it. */
export function buildReadFirstCommands(
  token: string,
  address: string,
): { download: string; run: string } {
  return {
    download: fill(DOWNLOAD_COMMAND_TEMPLATE, token, address),
    run: fill(RUN_DOWNLOADED_COMMAND_TEMPLATE, token, address),
  };
}
