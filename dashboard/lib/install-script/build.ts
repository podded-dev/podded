// Builds the /install.sh bootstrap script from the dashboard's configuration, and only from it:
// nothing from a request. Every value ends up inside single quotes in a script a client runs as
// root, so each one is checked strictly and anything odd means "no script", never "escaped".
// No "@/" imports here: the shell tests run this file directly with node.

// The bootstrap script served at GET /install.sh. Four values are filled in from the dashboard's
// own configuration (see build.ts); nothing else is ever interpolated into it.
//
// Kept as a string in code, not a file read at request time: the standalone build only ships what
// the bundler traces. The shell tests (install-script.test.sh) run the output of build.ts.
//
// Rules for editing: no `set -x`; every child that does not need a terminal gets `</dev/null`
// (this runs as `curl | sudo bash`, where stdin is the script itself); the function is called on
// the very last line so a truncated download never runs half a script.

// "§{" stands for "${": a template literal would expand the shell's own parameter expansions.
const INSTALL_SCRIPT_TEMPLATE = String.raw`#!/usr/bin/env bash
# Podded bootstrap. Run it as:  curl -fsSL <dashboard>/install.sh | sudo bash -s -- <options>
# It downloads release @VERSION@, checks it against a checksum written into this script, unpacks it
# under /opt/private-ai/release/@VERSION@ and starts the real installer there. It installs nothing else.
# To read before you run: curl -fsSL <dashboard>/install.sh -o install.sh, read it, then sudo bash install.sh.
set -euo pipefail

private_ai_bootstrap() {
  local version='@VERSION@'
  local sha256='@SHA256@'
  local base_url='@BASE_URL@'
  local dashboard_url='@DASHBOARD_URL@'
  # Test seams: where releases are unpacked, and which file describes the OS.
  local root="§{PRIVATE_AI_RELEASE_ROOT:-/opt/private-ai/release}"
  local os_release="§{PRIVATE_AI_OS_RELEASE:-/etc/os-release}"
  local say='podded:'

  fail() { echo "$say $*" >&2; exit 1; }

  [ "$(uname -s)" = "Linux" ] || fail "Linux is required."
  [ "$(id -u)" -eq 0 ] || fail "Run this as root: curl ... | sudo bash"
  case "$(uname -m)" in
    x86_64|aarch64) ;;
    *) fail "An x86_64 or aarch64 (arm64) machine is required." ;;
  esac

  if [ "§{PRIVATE_AI_ALLOW_UNSUPPORTED:-}" != "1" ]; then
    local os_id os_version
    os_id="$(sed -n 's/^ID=//p' "$os_release" 2>/dev/null | tr -d '"' | head -1)"
    os_version="$(sed -n 's/^VERSION_ID=//p' "$os_release" 2>/dev/null | tr -d '"' | head -1)"
    [ "$os_id" = "ubuntu" ] && [ "$os_version" = "24.04" ] \
      || fail "Ubuntu 24.04 is required (set PRIVATE_AI_ALLOW_UNSUPPORTED=1 to try anyway)."
  fi

  local tool
  for tool in curl tar sha256sum; do
    command -v "$tool" >/dev/null 2>&1 || fail "'$tool' is required but not installed."
  done

  local release_dir="$root/$version"
  if [ ! -f "$release_dir/installer/install.sh" ]; then
    mkdir -p "$root"
    local tmp
    tmp="$(mktemp -d "$root/.download.XXXXXX")"
    # shellcheck disable=SC2064
    trap "rm -rf '$tmp'" EXIT

    echo "$say Downloading release $version"
    curl --proto '=https' --tlsv1.2 -fsSL -o "$tmp/release.tar.gz" \
      "$base_url/v$version/private-ai-$version.tar.gz" </dev/null \
      || fail "Could not download release $version."

    local actual
    actual="$(sha256sum "$tmp/release.tar.gz" </dev/null | cut -d' ' -f1)"
    [ "$actual" = "$sha256" ] || fail "The download does not match its checksum. Nothing was installed."

    mkdir "$tmp/unpacked"
    # The package has one top-level folder, private-ai-<version>/; drop it so installer/ and agent/
    # sit side by side in the release folder.
    tar -xzf "$tmp/release.tar.gz" --strip-components=1 -C "$tmp/unpacked" </dev/null \
      || fail "Could not unpack the download."
    [ -f "$tmp/unpacked/installer/install.sh" ] && [ -f "$tmp/unpacked/agent/private_ai_agent.py" ] \
      || fail "The download does not contain the installer."
    # Only a verified, complete folder ever gets the final name, so its existence means "verified".
    mv "$tmp/unpacked" "$release_dir"
    rm -rf "$tmp"
    trap - EXIT
  else
    echo "$say Release $version is already unpacked"
  fi

  # An explicit --dashboard-url from the user comes later on the line, so it wins.
  exec "$release_dir/installer/install.sh" --dashboard-url "$dashboard_url" "$@" </dev/null
}

private_ai_bootstrap "$@"
`;

export type InstallScriptConfig = {
  version: string;
  sha256: string;
  baseUrl: string;
  dashboardUrl: string;
};

const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*)?$/;
const SHA256 = /^[0-9a-f]{64}$/;
// https only; a short list of characters that cannot break out of a quoted shell word.
const HTTPS_URL = /^https:\/\/[A-Za-z0-9.-]+(?::\d{1,5})?(?:\/[A-Za-z0-9._~/-]*)?$/;

type Env = Record<string, string | undefined>;

/** The configuration from environment variables, or null when anything is missing or invalid. */
export function readInstallScriptConfig(env: Env): InstallScriptConfig | null {
  const version = env["PRIVATE_AI_RELEASE_VERSION"];
  const sha256 = env["PRIVATE_AI_RELEASE_SHA256"];
  const baseUrl = env["PRIVATE_AI_RELEASE_BASE_URL"];
  const dashboardUrl = env["NEXT_PUBLIC_SITE_URL"];
  if (!version || !VERSION.test(version)) return null;
  if (!sha256 || !SHA256.test(sha256)) return null;
  if (!baseUrl || !HTTPS_URL.test(baseUrl)) return null;
  if (!dashboardUrl || !HTTPS_URL.test(dashboardUrl)) return null;
  return {
    version,
    sha256,
    baseUrl: baseUrl.replace(/\/+$/, ""),
    dashboardUrl: dashboardUrl.replace(/\/+$/, ""),
  };
}

/**
 * Where a release package is published: the layout the Release workflow writes and the bootstrap
 * above reads. The agent is told this address when it is asked to update (lib/server/agent-release.ts),
 * so the two paths are built here, in one place.
 *
 * `baseUrl` must already have passed readInstallScriptConfig's HTTPS_URL check, and `version` the
 * contract's release-version pattern; nothing here escapes anything.
 */
export function releasePackageUrl(baseUrl: string, version: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/v${version}/private-ai-${version}.tar.gz`;
}

/** The releases base address from the environment, or null when it is missing or not an https address. */
export function readReleaseBaseUrl(env: Env): string | null {
  const baseUrl = env["PRIVATE_AI_RELEASE_BASE_URL"];
  if (!baseUrl || !HTTPS_URL.test(baseUrl)) return null;
  return baseUrl.replace(/\/+$/, "");
}

export function buildInstallScript(config: InstallScriptConfig): string {
  const values: Record<string, string> = {
    "@VERSION@": config.version,
    "@SHA256@": config.sha256,
    "@BASE_URL@": config.baseUrl,
    "@DASHBOARD_URL@": config.dashboardUrl,
  };
  // One pass, so a value that happens to contain a placeholder is never expanded again.
  return INSTALL_SCRIPT_TEMPLATE.replaceAll("§{", "${").replace(
    /@(?:VERSION|SHA256|BASE_URL|DASHBOARD_URL)@/g,
    (m) => values[m],
  );
}
