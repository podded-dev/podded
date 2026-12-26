#!/bin/sh
# Start sshd as the developer user, with the pod's host key.
set -eu

# A preview has no SSH: preview-run runs the pull request's application (docs/specs/previews.md §6.2).
if [ "${PODDED_MODE:-}" = preview ]; then
  exec /usr/local/bin/preview-run
fi

state=/home/dev/.pod
mkdir -p "$state"
chmod 0755 /home/dev
chmod 0700 "$state"
# The agent makes the host key once and keeps it in a Secret (ADR 7), so it knows the fingerprint the
# dashboard shows and the key survives a restart, even of a new home. The mount is group-readable
# (fsGroup), which sshd refuses for its own key: copy it to a file only the developer can read.
# Without the Secret (a pod started by hand), the key is made once in the home, which is kept.
# The copy keeps the mount's read-only mode, so remove the last start's copy first. sshd never reads
# the public half.
if [ -f /etc/pod-host-key/ssh_host_ed25519_key ]; then
  rm -f "$state/ssh_host_ed25519_key" "$state/ssh_host_ed25519_key.pub"
  cp /etc/pod-host-key/ssh_host_ed25519_key "$state/"
elif [ ! -f "$state/ssh_host_ed25519_key" ]; then
  ssh-keygen -q -t ed25519 -N '' -f "$state/ssh_host_ed25519_key"
fi
# fsGroup can make the volume group-writable (kubelet), and sshd then refuses its own host key.
chmod 0600 "$state/ssh_host_ed25519_key"

# Codex, when the installation has a model gateway (ADR 11). Its user-level configuration is the
# only place `model_providers` takes effect, so the agent owns it: it is mounted read-only and
# copied, at every start, into CODEX_HOME, which must be writable (Codex also writes auth.json and
# history.jsonl) and is not the developer's home, where their own configuration would win. An edit
# made inside the pod therefore lasts until the pod restarts.
if [ -f /etc/pod-codex/config.toml ] && [ -n "${CODEX_HOME:-}" ]; then
  mkdir -p "$CODEX_HOME"
  rm -f "$CODEX_HOME/config.toml"
  cp /etc/pod-codex/config.toml "$CODEX_HOME/config.toml"
  chmod 0644 "$CODEX_HOME/config.toml"
fi

# Sessions get none of the container's environment, so sshd sets it (SetEnv, on one line):
# - PATH: the pod's tools are linked into /opt/tools/bin (see pod/README.md); ~/.local/bin for what the
#   developer installs. Before them, the language versions a project asks for (#356): Podded's shims
#   for the catalog's languages, then the shims mise makes for whatever else it installed.
#   Login shells reset PATH in /etc/profile, so /etc/profile.d/pod.sh adds it back.
# - The tools are pinned: no self-update (Claude Code, OpenCode), no toolchain download (Go).
# - The egress proxy (#148): the agent sets these in the pod, with the pod's own credentials in the URL.
#   NODE_USE_ENV_PROXY: Node's built-in fetch ignores HTTPS_PROXY without it.
# - The git relay (ADR 8): the pod's id and its token, which git-relay-ssh sends with each git request.
# - The model gateway (ADR 11): where Codex keeps its configuration, OpenCode's configuration (#258),
#   which declares the gateway's models so it fetches none from models.opencode.ai, and the pod's own
#   key for the gateway. The client's provider key is never here: only the gateway has it.
# - Application secrets (ADR 17): the trust variables and each secret's placeholder (below).
# - The headless browser (#358): where Playwright finds the `chromium` tool's browser and package (below).
setenv="PATH=/usr/local/lib/podded/shims:/opt/tools/bin:/home/dev/.local/bin:/usr/local/bin:/usr/bin:/bin:/home/dev/.local/share/mise/shims DISABLE_AUTOUPDATER=1"
setenv="$setenv OPENCODE_DISABLE_AUTOUPDATE=1 GOTOOLCHAIN=local NPM_CONFIG_PREFIX=/home/dev/.local"
setenv="$setenv MISE_AUTO_INSTALL=false"
# The headless browser (#358), when the pod has the `chromium` tool: a project's own Playwright finds
# the tool's Chromium instead of asking for a download, and a script anywhere can `require("playwright")`
# (the tool's copy, after the project's own node_modules).
if [ -d /opt/tools/chromium/browsers ]; then
  setenv="$setenv PLAYWRIGHT_BROWSERS_PATH=/opt/tools/chromium/browsers NODE_PATH=/opt/tools/chromium/lib/node_modules"
fi
pass_on() {
  value=$(printenv "$1" || true)
  case $value in
    "") ;;
    *[!A-Za-z0-9:/@.,_-]*) echo "pod: $1 has a character sshd cannot pass on; left out" >&2 ;;
    *) setenv="$setenv $1=$value" ;;
  esac
}
for name in HTTPS_PROXY HTTP_PROXY https_proxy http_proxy NO_PROXY no_proxy NODE_USE_ENV_PROXY \
            PODDED_POD_ID GIT_RELAY_TOKEN CODEX_HOME PODDED_API_KEY OPENCODE_CONFIG \
            OPENCODE_DISABLE_MODELS_FETCH; do
  pass_on "$name"
done

# Application secrets (ADR 17). The secret broker decrypts a request to a bound host with a leaf from
# that host's own authority, so every TLS client in a session must trust those authorities as well as
# the system's. The agent mounts their public halves (secret-broker-trust) when the pod's role holds
# a secret; one bundle is written at every start and each variable common tools read points at it.
# Without the mount nothing changes.
if [ -f /etc/pod-trust/authorities.pem ]; then
  bundle=$state/trust.pem
  rm -f "$bundle"
  cat /etc/ssl/certs/ca-certificates.crt /etc/pod-trust/authorities.pem > "$bundle"
  chmod 0444 "$bundle"
  for name in SSL_CERT_FILE CURL_CA_BUNDLE NODE_EXTRA_CA_CERTS REQUESTS_CA_BUNDLE PIP_CERT GIT_SSL_CAINFO; do
    setenv="$setenv $name=$bundle"
  done
fi
# Each secret's placeholder (never its value, which only the broker has), under the secret's name.
# The names are the settings', so the agent lists them, comma-separated, in PODDED_APPLICATION_SECRETS.
# The settings never name one Podded sets (contract/README.md); should one come anyway, Podded's wins.
names=$(printenv PODDED_APPLICATION_SECRETS || true)
case $names in
  *[!A-Za-z0-9_,]*) echo "pod: PODDED_APPLICATION_SECRETS is not a list of names; no secret passed on" >&2; names= ;;
esac
passed=
IFS=,
for name in $names; do
  case $(printf '%s' "$name" | tr '[:lower:]' '[:upper:]') in
    "" | [0-9]* | PODDED_* | PATH | HOME | USER | SHELL | TERM)
      echo "pod: '$name' is not a name an application secret can have; left out" >&2 ;;
    *)
      case " $setenv" in
        *" $name="*) echo "pod: $name is already set for sessions; the application secret is left out" >&2 ;;
        *) pass_on "$name"
           case " $setenv" in *" $name="*) passed="${passed:+$passed,}$name" ;; esac ;;
      esac ;;
  esac
done
unset IFS
# The names of those passed on, for podded-check (#308): which secrets a session holds.
if [ -n "$passed" ]; then
  setenv="$setenv PODDED_APPLICATION_SECRETS=$passed"
fi

exec /usr/sbin/sshd -D -e -f /etc/ssh/sshd_config.pod -o "SetEnv=$setenv"
