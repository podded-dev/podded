#!/usr/bin/env bash
# One-command installer for the Podded stack.
#
#   sudo ./install.sh                     workspace mode: developers' pods, no model (the default)
#   sudo ./install.sh --mode chat         chat mode: the chat app and its models
#
# What it does in chat mode, in order:
#   1. checks the machine (RAM, disk, internet, tools)
#   2. installs k3s (lightweight Kubernetes) and helm if they are missing
#   3. creates random secrets for the gateway
#   4. installs the chart with the network lockdown OFF (internet is needed once)
#   5. downloads the models listed in chart/values.yaml (or in the --values file)
#   6. creates one gateway key per group in groups.txt
#   7. turns the network lockdown ON
#   8. runs the self-checks
#   9. starts the agent service (private-ai-agent) when the machine is enrolled
#
# In workspace mode it only checks the machine, installs k3s, helm and age, installs the chart's
# workspaces stack (the pods namespace, the egress proxy and their lockdown, never lifted), starts
# the agent and prints the machine key's fingerprint, to confirm it in the dashboard (ADR 16).
#
# With --agent-token the machine is enrolled in the dashboard right after step 1.
# Safe to re-run. If every model is already downloaded, the lockdown is never lifted.
# The mode is saved in /etc/private-ai/mode: a re-run without --mode keeps it, and another mode is
# refused until ./uninstall.sh has run.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/lib.sh
source "$HERE/scripts/lib.sh"
# shellcheck source=versions.env
source "$HERE/versions.env"

CHART="$HERE/chart"
# Files written by the agent. When they exist, a plain ./install.sh uses them, so a
# manual re-run never reverts the machine to the shipped groups and models.
ETC_DIR="${PRIVATE_AI_ETC:-/etc/private-ai}"
MODE_FILE="$ETC_DIR/mode"
MODE=""
GROUPS_FILE=""
VALUES_FILE=""
SKIP_K3S=0
WANT_LOCKDOWN=true
RUN_CHECK=1
OLLAMA_STORAGE="${OLLAMA_STORAGE:-60Gi}"
OLLAMA_CLAIM="ollama-models"
WEBUI_ADMIN_EMAIL="admin@private-ai.local"

# The agent (see docs/adr/0002). The token is only ever held in this variable: it is
# passed to the agent on stdin, never written to disk or logged.
AGENT_TOKEN="${PRIVATE_AI_ENROLLMENT_TOKEN:-}"
unset PRIVATE_AI_ENROLLMENT_TOKEN   # do not hand it to every child process
DASHBOARD_URL="${PRIVATE_AI_DASHBOARD_URL:-}"
AGENT_SRC="${PRIVATE_AI_AGENT_SRC:-$HERE/../agent/private_ai_agent.py}"
AGENT_DIR="${PRIVATE_AI_AGENT_DIR:-/opt/private-ai/agent}"
# The tool catalog the agent builds pods from (workspace mode). The same path in the repository and
# in the release package.
TOOL_CATALOG_SRC="${PRIVATE_AI_TOOL_CATALOG_SRC:-$HERE/../dashboard/lib/tool-catalog.data.json}"
# The release package this installer came from: release/build_release.py writes VERSION at the
# package root, next to installer/. A checkout has none, and the agent then reports no release.
VERSION_FILE="${PRIVATE_AI_RELEASE_VERSION_FILE:-$HERE/../VERSION}"
AGENT_KEY="${PRIVATE_AI_KEY_PATH:-$ETC_DIR/agent.key}"
AGENT_ENV="$ETC_DIR/agent.env"
SYSTEMD_DIR="${PRIVATE_AI_SYSTEMD_DIR:-/etc/systemd/system}"
AGENT_SERVICE="private-ai-agent"
# What the agent makes the machine key with (ADR 16): Ubuntu's `age` package.
AGE_KEYGEN="${PRIVATE_AI_AGE_KEYGEN:-age-keygen}"

usage() {
  cat <<'EOF'
Usage: sudo ./install.sh [options]

  --mode M         chat (the chat app and its models) or workspaces (developers' pods,
                   no model). Default: the mode saved by an earlier install, else workspaces.
  --skip-k3s       use the Kubernetes cluster kubectl already points to
                   (does not install k3s; no sudo needed if helm is installed)
  --no-lockdown    leave the network lockdown OFF (testing only)
  --no-check       do not run the self-checks at the end
  --groups FILE    groups file (default: /etc/private-ai/groups.txt if it exists,
                   else groups.txt next to this script)
  --values FILE    extra chart values (helm -f), e.g. a models override
                   (default: /etc/private-ai/models.values.yaml if it exists)
  --agent-token T  enrollment token (enr_...) from the dashboard: enrolls this machine
                   and replaces any agent key already here. Without it, an existing
                   key is kept and enrollment is skipped.
                   (or set PRIVATE_AI_ENROLLMENT_TOKEN, to keep it out of shell history)
  --dashboard-url U  dashboard address (default: PRIVATE_AI_DASHBOARD_URL, else the
                   one saved by an earlier install). Needed with a token.
  -h, --help       show this help

Environment: OLLAMA_STORAGE (default 60Gi) = size of the model disk, used at first
install only (an existing disk is never resized).
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --skip-k3s)    SKIP_K3S=1 ;;
    --no-lockdown) WANT_LOCKDOWN=false ;;
    --no-check)    RUN_CHECK=0 ;;
    --mode)
      [ $# -ge 2 ] || die "--mode needs chat or workspaces"
      MODE="$2"
      shift
      ;;
    --groups)
      [ $# -ge 2 ] || die "--groups needs a file name"
      GROUPS_FILE="$2"
      shift
      ;;
    --values)
      [ $# -ge 2 ] || die "--values needs a file name"
      VALUES_FILE="$2"
      shift
      ;;
    --agent-token)
      [ $# -ge 2 ] || die "--agent-token needs a token"
      AGENT_TOKEN="$2"
      shift
      ;;
    --dashboard-url)
      [ $# -ge 2 ] || die "--dashboard-url needs an address"
      DASHBOARD_URL="$2"
      shift
      ;;
    -h|--help) usage; exit 0 ;;
    *) die "Unknown option: $1 (try --help)" ;;
  esac
  shift
done

case "$MODE" in
  ""|chat|workspaces) ;;
  *) die "The mode must be chat or workspaces, not '$MODE'" ;;
esac
# Switching an installed machine to the other mode is refused: helm would delete the other stack's
# data (chats and gateway keys, or the pods), and the running agent would keep the old mode.
SAVED_MODE=""
[ ! -f "$MODE_FILE" ] || SAVED_MODE="$(tr -d '[:space:]' < "$MODE_FILE")"
if [ -n "$MODE" ] && [ -n "$SAVED_MODE" ] && [ "$MODE" != "$SAVED_MODE" ]; then
  die "This machine runs $SAVED_MODE mode. To switch to $MODE mode, run ./uninstall.sh first (it deletes the $SAVED_MODE data)"
fi
MODE="${MODE:-${SAVED_MODE:-workspaces}}"
if [ -z "$GROUPS_FILE" ]; then
  if [ -f "$ETC_DIR/groups.txt" ]; then GROUPS_FILE="$ETC_DIR/groups.txt"; else GROUPS_FILE="$HERE/groups.txt"; fi
fi
if [ -z "$VALUES_FILE" ] && [ -f "$ETC_DIR/models.values.yaml" ]; then
  VALUES_FILE="$ETC_DIR/models.values.yaml"
fi

# ---------------------------------------------------------------- preflight --
preflight() {
  local c mem_gb disk_gb
  log "Checking the machine"
  [ "$(uname -s)" = "Linux" ] || die "Linux is required"
  for c in curl openssl python3; do
    command -v "$c" >/dev/null 2>&1 || die "'$c' is required but not installed"
  done
  if [ "$SKIP_K3S" -eq 0 ] && [ "$(id -u)" -ne 0 ]; then
    die "Run this script with sudo (it installs k3s)"
  fi
  if [ "$MODE" = chat ]; then
    [ -f "$GROUPS_FILE" ] || die "Groups file not found: $GROUPS_FILE"
  else
    # The agent makes each pod's SSH host key with it.
    command -v ssh-keygen >/dev/null 2>&1 || die "'ssh-keygen' is required in workspace mode (package openssh-client)"
  fi
  [ -z "$VALUES_FILE" ] || [ -f "$VALUES_FILE" ] || die "Values file not found: $VALUES_FILE"
  if [ -n "$AGENT_TOKEN" ]; then
    [ "$(id -u)" -eq 0 ] || die "Run this script with sudo (enrolling the agent writes to $ETC_DIR)"
    [ -f "$AGENT_SRC" ] || die "Agent not found: $AGENT_SRC"
    [ -n "$DASHBOARD_URL" ] || DASHBOARD_URL="$(saved_dashboard_url)"
    [ -n "$DASHBOARD_URL" ] || die "A dashboard address is needed with a token: --dashboard-url https://..."
  fi
  log "Mode: $MODE"
  [ "$MODE" = workspaces ] || log "Groups file: $GROUPS_FILE"
  [ -z "$VALUES_FILE" ] || log "Values file: $VALUES_FILE"

  mem_gb="$(awk '/MemTotal/ {printf "%d", $2/1024/1024}' /proc/meminfo)"
  disk_gb="$(df -BG --output=avail /var/lib 2>/dev/null | tail -1 | tr -dc '0-9' || true)"
  if [ "$MODE" = workspaces ]; then
    # No model on the machine: k3s, the agent and a few developers' pods.
    [ "$mem_gb" -ge 3 ] || warn "Only ${mem_gb} GB of RAM detected; 4 GB or more is recommended"
    if [ -n "$disk_gb" ] && [ "$disk_gb" -lt 20 ]; then
      warn "Only ${disk_gb} GB of free disk; 20 GB or more is recommended"
    fi
  else
    [ "$mem_gb" -ge 12 ] || warn "Only ${mem_gb} GB of RAM detected; 16 GB or more is recommended"
    if [ -n "$disk_gb" ] && [ "$disk_gb" -lt 80 ]; then
      warn "Only ${disk_gb} GB of free disk; 80 GB or more is recommended (the model disk alone is 60 GB)"
    fi
  fi

  curl -sf -I --max-time 10 https://get.k3s.io >/dev/null 2>&1 \
    || die "No internet access. It is needed once, to install k3s and pull images (and, in chat mode, download models). Offline install is not supported yet"
}

# ------------------------------------------------------------------ agent ---
saved_dashboard_url() {
  [ -f "$AGENT_ENV" ] || return 0
  sed -n 's/^PRIVATE_AI_DASHBOARD_URL=//p' "$AGENT_ENV" | tail -1
}

# How many days the machine's audit log keeps its files (#154): what an administrator set in agent.env,
# kept when the installer writes the file again (an update does), else 90.
saved_audit_retention_days() {
  local days=""
  [ ! -f "$AGENT_ENV" ] || days="$(sed -n 's/^PRIVATE_AI_AUDIT_RETENTION_DAYS=//p' "$AGENT_ENV" | tail -1)"
  printf '%s\n' "${days:-90}"
}

chart_version() {
  awk '/^version:/ {gsub(/["\047]/, "", $2); print $2; exit}' "$CHART/Chart.yaml"
}

# The release this installer is part of, or nothing when it is a checkout. The agent reports it and
# compares it with the release the dashboard offers, to know whether it is behind (#179, ADR 9).
release_version() {
  [ -f "$VERSION_FILE" ] || return 0
  head -1 "$VERSION_FILE" | tr -d '[:space:]'
}

# Exchanges the token for an agent key (replacing any existing one). Runs early: the
# token only lives 24 hours and a full install can take a long time.
enroll_agent() {
  if [ -z "$AGENT_TOKEN" ]; then
    if [ -f "$AGENT_KEY" ]; then
      log "Agent already enrolled: keeping its key"
    else
      log "No enrollment token: skipping enrollment"
    fi
    return 0
  fi
  log "Enrolling this machine in the dashboard"
  mkdir -p "$(dirname "$AGENT_KEY")"
  printf '%s\n' "$AGENT_TOKEN" \
    | PRIVATE_AI_DASHBOARD_URL="$DASHBOARD_URL" PRIVATE_AI_KEY_PATH="$AGENT_KEY" \
      PRIVATE_AI_CHART_VERSION="$(chart_version)" python3 "$AGENT_SRC" enroll \
    || die "Enrollment failed (a token is single-use and expires after 24 hours: create a new one in the dashboard)"
  AGENT_TOKEN=""
}

# Copies the agent, writes its small config file and the systemd unit, then starts the
# service. "start" does nothing when it already runs, so an install triggered by the
# agent itself never restarts the agent that is waiting for it.
start_agent() {
  [ -f "$AGENT_KEY" ] || { log "Not enrolled: the agent service is not installed"; return 0; }
  if [ "$(id -u)" -ne 0 ]; then
    warn "Not root: the agent service was not installed"
    return 0
  fi
  [ -f "$AGENT_SRC" ] || die "Agent not found: $AGENT_SRC"
  [ -n "$DASHBOARD_URL" ] || DASHBOARD_URL="$(saved_dashboard_url)"
  [ -n "$DASHBOARD_URL" ] || { warn "No dashboard address known: the agent service was not installed"; return 0; }
  log "Installing the agent service"
  mkdir -p "$AGENT_DIR" "$ETC_DIR" "$SYSTEMD_DIR"
  install -m 0755 "$AGENT_SRC" "$AGENT_DIR/private_ai_agent.py"
  # The agent's workspace mode (pods.py, git_access.py for the git relay, gateway.py for the model
  # gateway, previews.py for the previews, machine_key.py for the machine key, sealed_secrets.py for
  # the secrets sealed to it, machine_secrets.py for those set on the machine, secret_broker.py for
  # the secret broker, blocked_hosts.py for the hosts the egress proxy refused, audit_log.py and
  # pod_logs.py for the machine's audit log, agent_actions.py for the agent actions collector,
  # mcp_relay.py for the MCP relay),
  # imported from the agent's own folder. Every module the
  # release ships must be listed here: release/test_build_release.py checks it.
  local module retention
  for module in pods.py git_access.py gateway.py previews.py machine_key.py sealed_secrets.py machine_secrets.py secret_broker.py blocked_hosts.py audit_log.py pod_logs.py agent_actions.py mcp_relay.py; do
    [ -f "$(dirname "$AGENT_SRC")/$module" ] || die "Agent not complete: $(dirname "$AGENT_SRC")/$module is missing"
    install -m 0644 "$(dirname "$AGENT_SRC")/$module" "$AGENT_DIR/$module"
  done
  if [ -f "$TOOL_CATALOG_SRC" ]; then
    install -m 0644 "$TOOL_CATALOG_SRC" "$AGENT_DIR/tool-catalog.json"
  elif [ "$MODE" = workspaces ]; then
    warn "Tool catalog not found ($TOOL_CATALOG_SRC): the agent cannot create pods"
  fi
  retention="$(saved_audit_retention_days)"
  cat > "$AGENT_ENV" <<EOF
PRIVATE_AI_DASHBOARD_URL=$DASHBOARD_URL
PRIVATE_AI_INSTALLER_DIR=$HERE
PRIVATE_AI_CHART_VERSION=$(chart_version)
PRIVATE_AI_RELEASE_VERSION=$(release_version)
PRIVATE_AI_ETC=$ETC_DIR
PRIVATE_AI_KEY_PATH=$AGENT_KEY
PRIVATE_AI_MODE=$MODE
# Workspace mode: days the audit log in /var/log/private-ai/audit keeps (records about people: keep it short)
PRIVATE_AI_AUDIT_RETENTION_DAYS=$retention
EOF
  chmod 0644 "$AGENT_ENV"
  cat > "$SYSTEMD_DIR/$AGENT_SERVICE.service" <<EOF
[Unit]
Description=Podded agent (settings and status for the dashboard)
After=network-online.target k3s.service
Wants=network-online.target

[Service]
EnvironmentFile=$AGENT_ENV
ExecStart=$(command -v python3) $AGENT_DIR/private_ai_agent.py run
Restart=always
RestartSec=10

[Install]
WantedBy=multi-user.target
EOF
  systemctl daemon-reload
  systemctl enable "$AGENT_SERVICE" >/dev/null 2>&1 || warn "Could not enable the agent service at boot"
  systemctl start "$AGENT_SERVICE" || warn "Could not start the agent service (check: systemctl status $AGENT_SERVICE)"
}

# The machine key's lines of the summary (ADR 16): its fingerprint, for the administrator to compare
# with the one the dashboard shows before confirming it there. The agent's own command makes the key
# when there is none yet, as the agent does when it starts, and never replaces one. Nothing without
# the agent: no dashboard knows this machine then.
machine_key_summary() {
  { [ -f "$AGENT_KEY" ] && [ -f "$AGENT_DIR/private_ai_agent.py" ] && [ "$(id -u)" -eq 0 ]; } || return 0
  local fingerprint
  fingerprint="$(PRIVATE_AI_ETC="$ETC_DIR" PRIVATE_AI_AGE_KEYGEN="$AGE_KEYGEN" \
    python3 "$AGENT_DIR/private_ai_agent.py" machine-key 2>/dev/null | sed -n 's/^Fingerprint: //p')" || true
  if [ -z "$fingerprint" ]; then
    echo "  Machine key: could not be made (see: sudo python3 $AGENT_DIR/private_ai_agent.py machine-key)"
    return 0
  fi
  echo "  Machine key: $fingerprint"
  echo "               Confirm it on the dashboard's Keys & access page once it shows the same."
}

# ----------------------------------------------------------------- k3s/helm --
install_k3s() {

  if [ "$SKIP_K3S" -eq 1 ]; then
    log "Using the existing Kubernetes cluster (--skip-k3s)"
    return
  fi
  export KUBECONFIG=/etc/rancher/k3s/k3s.yaml
  if ! command -v k3s >/dev/null 2>&1 && [ ! -x /usr/local/bin/k3s ]; then
    log "Installing k3s"
    curl -sfL https://get.k3s.io | INSTALL_K3S_VERSION="$K3S_VERSION" sh -
  else
    log "k3s is already installed"
  fi
  log "Waiting for the Kubernetes node to be ready"
  for _ in $(seq 1 60); do
    if kubectl get nodes 2>/dev/null | awk 'NR>1 && $2=="Ready" {found=1} END {exit !found}'; then
      return
    fi
    sleep 3
  done
  die "k3s did not become ready (check: sudo systemctl status k3s)"
}

install_helm() {
  if command -v helm >/dev/null 2>&1; then
    log "helm is already installed"
    return
  fi
  log "Installing helm $HELM_VERSION"
  local arch sum tmp file
  case "$(uname -m)" in
    x86_64|amd64)  arch=amd64; sum="$HELM_SHA256_AMD64" ;;
    aarch64|arm64) arch=arm64; sum="$HELM_SHA256_ARM64" ;;
    *) die "Unsupported CPU for helm: $(uname -m)" ;;
  esac
  file="helm-$HELM_VERSION-linux-$arch.tar.gz"
  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' RETURN
  curl -fsSL "https://get.helm.sh/$file" -o "$tmp/$file" \
    || die "Could not download helm $HELM_VERSION"
  (cd "$tmp" && echo "$sum  $file" | sha256sum -c - >/dev/null) \
    || die "helm download does not match its pinned checksum"
  tar -xzf "$tmp/$file" -C "$tmp" || die "Could not unpack the helm download"
  install -m 0755 "$tmp/linux-$arch/helm" /usr/local/bin/helm \
    || die "Could not install helm (it needs root to write to /usr/local/bin)"
}

# Workspace mode: the agent makes the machine key with age-keygen (ADR 16). Ubuntu ships it in the
# `age` package (universe, enabled on its server images), installed here when it is missing. The only
# package install.sh installs: stopping with the package name, as for ssh-keygen, would make every
# installed machine's next update fail until someone installed age by hand. A failed update keeps the
# release the machine runs, so a mirror that cannot be reached breaks nothing while it is retried.
install_age() {
  if command -v "$AGE_KEYGEN" >/dev/null 2>&1; then
    log "age is already installed"
    return
  fi
  if [ "$(id -u)" -ne 0 ]; then
    warn "Not root: age was not installed, so the agent cannot make the machine key"
    return 0
  fi
  command -v apt-get >/dev/null 2>&1 || die "'age' is required in workspace mode: install it (package age)"
  log "Installing age"
  # A fresh server may still be running its first apt (unattended upgrades): wait for it, not fail.
  { apt-get -o DPkg::Lock::Timeout=300 update -qq \
      && DEBIAN_FRONTEND=noninteractive apt-get -o DPkg::Lock::Timeout=300 \
        install -y --no-install-recommends -qq age; } >/dev/null \
    || die "Could not install age, which Ubuntu ships in its universe component. Enable it (sudo add-apt-repository universe) and check that this machine reaches the Ubuntu mirrors (sudo apt-get update), then run install.sh again"
}

# ------------------------------------------------------------------- helm ---
# Prints "-f FILE" when a values file is in use (word-splitting is intended).
values_args() {
  if [ -n "$VALUES_FILE" ]; then echo "-f $VALUES_FILE"; fi
}

# Creates the chat app's first administrator (secret "webui-admin") on a fresh install.
# The password goes to kubectl on stdin, never in its arguments, and is only kept in
# NEW_ADMIN_PASSWORD so main() can show it once at the end.
# A machine whose chat app is deployed with the login OFF keeps it off: turning it on may
# not work on existing data, see the README. This is read from the deployed chat app, not
# guessed from the missing secret, so deleting the secret never switches the login off.
NEW_ADMIN_PASSWORD=""
WEBUI_AUTH_ARG=""
ensure_webui_admin() {
  if kubectl -n "$NS" get secret webui-admin >/dev/null 2>&1; then
    return
  fi
  if helm status "$RELEASE" -n "$NS" >/dev/null 2>&1; then
    local deployed
    deployed="$(kubectl -n "$NS" get deploy open-webui \
      -o jsonpath='{.spec.template.spec.containers[0].env[?(@.name=="WEBUI_AUTH")].value}' 2>/dev/null || true)"
    if [ "$deployed" != "True" ]; then
      WEBUI_AUTH_ARG="--set openWebui.auth=false"
      warn "This machine was installed with the chat app login OFF and is left that way."
      warn "To turn the login on, follow 'Machines installed with login off' in the README."
      return
    fi
    warn "webui-admin was missing on a machine with the login on: recreating it (its password is not shown)."
  fi
  NEW_ADMIN_PASSWORD="$(openssl rand -hex 12)"
  printf '%s' "$NEW_ADMIN_PASSWORD" | kubectl -n "$NS" create secret generic webui-admin \
    --from-literal=email="$WEBUI_ADMIN_EMAIL" --from-file=password=/dev/stdin >/dev/null
}

# Prints the chat stack's settings in chat mode, nothing in workspace mode (word-splitting is intended).
chat_args() {
  if [ "$MODE" = chat ]; then echo "--set ollama.existingClaim=$OLLAMA_CLAIM $WEBUI_AUTH_ARG"; fi
}

# Workspace mode: previews (#236) may use a quarter of the machine's memory together (the chart's
# ResourceQuota). Without /proc/meminfo the chart's own value stays; HELM_ARGS, given after, wins.
previews_args() {
  local kib
  [ "$MODE" = workspaces ] || return 0
  kib="$(awk '/^MemTotal:/ {print $2}' "${PRIVATE_AI_MEMINFO:-/proc/meminfo}" 2>/dev/null || true)"
  [ -n "$kib" ] || return 0
  echo "--set workspaces.previews.quota=$((kib / 4 / 1024))Mi"
}

# $1 = true|false : network lockdown on or off
helm_apply() {
  # HELM_ARGS lets you pass extra settings, for example: HELM_ARGS="--set openWebui.auth=true"
  # shellcheck disable=SC2086,SC2046
  helm upgrade --install "$RELEASE" "$CHART" \
    --namespace "$NS" \
    $(values_args) \
    --set "stack=$MODE" \
    --set "lockdown.enabled=$1" \
    $(chat_args) \
    $(previews_args) \
    ${HELM_ARGS:-} >/dev/null
}

wait_rollout() {
  kubectl -n "$NS" rollout status "deploy/$1" --timeout="${2:-900s}" >/dev/null \
    || die "deployment '$1' did not become ready (check: kubectl -n $NS describe pod -l app=$1)"
}

# ----------------------------------------------------------------- models ---
norm() {
  case "$1" in
    *:*) echo "$1" ;;
    *)   echo "$1:latest" ;;
  esac
}

# Model names (as ollama calls them) the chart asks for, read from the rendered chart.
desired_models() {
  # shellcheck disable=SC2046
  helm template "$RELEASE" "$CHART" --namespace "$NS" $(values_args) \
      --set "ollama.existingClaim=$OLLAMA_CLAIM" \
      --show-only templates/litellm-config.yaml \
    | grep -E 'model: ollama(_chat)?/' \
    | sed -E 's/.*model: ollama(_chat)?\///' \
    | tr -d ' \r'
}

installed_models() {
  kubectl -n "$NS" exec deploy/ollama -- ollama list 2>/dev/null | awk 'NR>1 {print $1}' || true
}

missing_models() {
  local installed d
  installed="$(installed_models)"
  for d in $(desired_models); do
    if ! printf '%s\n' "$installed" | grep -qxF "$(norm "$d")"; then
      echo "$d"
    fi
  done
}

pull_model() {
  local m="$1" attempt
  for attempt in 1 2 3; do
    log "Downloading model $m (attempt $attempt of 3)"
    if kubectl -n "$NS" exec deploy/ollama -- ollama pull "$m"; then
      return 0
    fi
    sleep 5
  done
  die "Could not download model '$m'"
}

# ----------------------------------------------------------------- extras ---
ensure_namespace_and_volume() {
  kubectl get namespace "$NS" >/dev/null 2>&1 || kubectl create namespace "$NS" >/dev/null
  # The model disk lives outside the chart, so uninstalling does not delete the models.
  # Its size is fixed at first install: Kubernetes refuses to resize it, so a re-run leaves it alone.
  if kubectl -n "$NS" get pvc "$OLLAMA_CLAIM" >/dev/null 2>&1; then
    return
  fi
  kubectl apply -f - >/dev/null <<EOF
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: $OLLAMA_CLAIM
  namespace: $NS
spec:
  accessModes: ["ReadWriteOnce"]
  resources:
    requests:
      storage: $OLLAMA_STORAGE
EOF
}

# Lets the user who ran sudo use kubectl without it.
setup_user_kubeconfig() {
  local home dest
  if [ "$SKIP_K3S" -eq 1 ] || [ -z "${SUDO_USER:-}" ] || [ "$SUDO_USER" = "root" ]; then
    return
  fi
  home="$(getent passwd "$SUDO_USER" | cut -d: -f6)"
  [ -n "$home" ] || return
  mkdir -p "$home/.kube"
  if [ -e "$home/.kube/config" ]; then
    dest="$home/.kube/k3s-private-ai.yaml"   # never overwrite an existing config
  else
    dest="$home/.kube/config"
  fi
  cp /etc/rancher/k3s/k3s.yaml "$dest"
  chown -R "$SUDO_USER":"$(id -gn "$SUDO_USER")" "$home/.kube"
  chmod 600 "$dest"
  KUBECONFIG_HINT="$dest"
}

# The lockdown is lifted while models download. If the script stops for any
# reason in that window (a failed download, Ctrl-C), put it back before exiting.
LOCKDOWN_LIFTED=0
restore_lockdown() {
  local rc=$?
  trap - EXIT
  if [ "$LOCKDOWN_LIFTED" -eq 1 ] && [ "$WANT_LOCKDOWN" = true ]; then
    LOCKDOWN_LIFTED=0
    warn "Stopped before the end: putting the network lockdown back"
    if ! helm_apply true; then
      warn "Could NOT re-apply the lockdown. It is still OFF: run ./install.sh again, or helm upgrade with lockdown.enabled=true"
    fi
  fi
  exit "$rc"
}

# Remembered so a re-run without --mode (by hand or by the agent) keeps this machine's mode.
save_mode() {
  if ! { mkdir -p "$ETC_DIR" && printf '%s\n' "$MODE" > "$MODE_FILE"; } 2>/dev/null; then
    warn "Could not save the mode in $MODE_FILE: pass --mode $MODE again on the next run"
  fi
}

# Workspace mode: no model and no chat service. The chart only adds the pods namespace, the egress
# proxy and their lockdown, which needs no internet access, so it is never lifted.
install_workspaces() {
  kubectl get namespace "$NS" >/dev/null 2>&1 || kubectl create namespace "$NS" >/dev/null
  log "Installing the workspaces stack"
  helm_apply "$WANT_LOCKDOWN"
  log "Waiting for the egress proxy"
  kubectl -n "$EGRESS_NS" rollout status deploy/egress-proxy --timeout=300s >/dev/null \
    || die "the egress proxy did not become ready (check: kubectl -n $EGRESS_NS describe pod -l app=egress-proxy)"
  # The model gateway (#186, ADR 11), unless it was switched off
  # (HELM_ARGS="--set workspaces.gateway.enabled=false"). Its secrets are made here, after the
  # chart has made the namespace, and never leave this machine; the agent writes the rest.
  if kubectl get namespace "$GATEWAY_NS" >/dev/null 2>&1; then
    "$HERE/scripts/create-secrets.sh" workspaces
    log "Waiting for the model gateway"
    kubectl -n "$GATEWAY_NS" rollout status deploy/gateway-db --timeout=300s >/dev/null \
      || die "the gateway's database did not become ready (check: kubectl -n $GATEWAY_NS describe pod -l app=gateway-db)"
    kubectl -n "$GATEWAY_NS" rollout status deploy/gateway --timeout=600s >/dev/null \
      || die "the model gateway did not become ready (check: kubectl -n $GATEWAY_NS describe pod -l app=gateway)"
  fi
  setup_user_kubeconfig
  if [ "$RUN_CHECK" -eq 1 ]; then
    log "Running the self-checks"
    "$HERE/selfcheck.sh" || warn "Some checks failed: see the list above"
  fi
  start_agent
  echo
  echo "Done."
  echo "  Re-check:  ./selfcheck.sh"
  if [ -n "$KUBECONFIG_HINT" ]; then
    echo "  kubectl:   export KUBECONFIG=$KUBECONFIG_HINT"
  fi
  machine_key_summary
}

# ------------------------------------------------------------------- main ---
main() {
  KUBECONFIG_HINT=""

  preflight
  enroll_agent
  install_k3s
  use_kubeconfig
  install_helm
  save_mode
  if [ "$MODE" = workspaces ]; then
    install_age
    install_workspaces
    return
  fi
  ensure_namespace_and_volume
  "$HERE/scripts/create-secrets.sh"
  ensure_webui_admin

  had_webui_key=0
  if kubectl -n "$NS" get secret key-webui >/dev/null 2>&1; then
    had_webui_key=1
  fi

  # Do we need to open the door to the internet (to download models)?
  need_pull=1
  if helm status "$RELEASE" -n "$NS" >/dev/null 2>&1; then
    missing="$(missing_models)"
    if [ -z "$missing" ]; then
      need_pull=0
    fi
  fi

  if [ "$need_pull" -eq 1 ]; then
    log "Installing the stack (internet access is open during this step)"
    trap restore_lockdown EXIT
    trap 'exit 130' INT
    trap 'exit 143' TERM
    LOCKDOWN_LIFTED=1   # set first: a helm call that fails halfway may already have lifted it
    helm_apply false
    wait_rollout ollama
    wait_rollout litellm-db
    wait_rollout litellm
    for m in $(missing_models); do
      pull_model "$m"
    done
  else
    log "All models are already downloaded: the lockdown is not lifted"
    helm_apply "$WANT_LOCKDOWN"
    wait_rollout litellm-db
    wait_rollout litellm
  fi

  "$HERE/scripts/setup-keys.sh" "$GROUPS_FILE"

  if [ "$need_pull" -eq 1 ]; then
    log "Applying the network lockdown"
    helm_apply "$WANT_LOCKDOWN"
    LOCKDOWN_LIFTED=0
  fi

  # The chat app waits for its key: restart it if the key was just created.
  if [ "$had_webui_key" -eq 0 ]; then
    kubectl -n "$NS" rollout restart deploy/open-webui >/dev/null
  fi
  log "Waiting for the chat app (the first start can take a few minutes)"
  wait_rollout open-webui

  setup_user_kubeconfig

  if [ "$RUN_CHECK" -eq 1 ]; then
    log "Running the self-checks"
    "$HERE/selfcheck.sh" || warn "Some checks failed: see the list above"
  fi

  start_agent

  ip="$(hostname -I 2>/dev/null | awk '{print $1}' || true)"
  echo
  echo "Done."
  echo "  Chat app:  http://${ip:-<machine-ip>}:30080"
  if [ -n "$NEW_ADMIN_PASSWORD" ]; then
    echo "  Login:     $WEBUI_ADMIN_EMAIL"
    echo "  Password:  $NEW_ADMIN_PASSWORD"
    echo "             (shown once: write it down, then change it in the chat app's settings)"
  fi
  echo "  Re-check:  ./selfcheck.sh"
  if [ -n "$KUBECONFIG_HINT" ]; then
    echo "  kubectl:   export KUBECONFIG=$KUBECONFIG_HINT"
  fi
}

# Sourcing this file (tests) defines the functions without running anything.
if [ "${BASH_SOURCE[0]}" = "$0" ]; then
  main
fi
