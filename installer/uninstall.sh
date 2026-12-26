#!/usr/bin/env bash
# Removes the Podded stack.
#
#   sudo ./uninstall.sh [--yes] [--delete-models] [--delete-audit-log] [--remove-k3s]
#
# By default the downloaded models are KEPT, so a reinstall does not download
# them again. Chats, uploaded documents, gateway keys and secrets are deleted.
# The agent service, /etc/private-ai/ (agent key, rendered settings) and
# /var/lib/private-ai/ (agent state) are removed too. The machine's audit log
# (/var/log/private-ai/audit/) is KEPT: it is evidence. Export what you need
# first (private_ai_agent.py audit export), then --delete-audit-log removes it.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/lib.sh
source "$HERE/scripts/lib.sh"
use_kubeconfig

ETC_DIR="${PRIVATE_AI_ETC:-/etc/private-ai}"
STATE_DIR="${PRIVATE_AI_STATE_DIR:-/var/lib/private-ai}"
AGENT_DIR="${PRIVATE_AI_AGENT_DIR:-/opt/private-ai/agent}"
SYSTEMD_DIR="${PRIVATE_AI_SYSTEMD_DIR:-/etc/systemd/system}"
AUDIT_DIR="${PRIVATE_AI_AUDIT_DIR:-/var/log/private-ai/audit}"
AGENT_SERVICE="private-ai-agent"

# Removes a directory, refusing an empty or root path (an unset variable must never expand to /).
remove_dir() {
  case "$1" in
    ""|"/") warn "Refusing to remove '$1'"; return 0 ;;
  esac
  rm -rf -- "$1"
}

ASSUME_YES=0
DELETE_MODELS=0
DELETE_AUDIT_LOG=0
REMOVE_K3S=0

while [ $# -gt 0 ]; do
  case "$1" in
    --yes)           ASSUME_YES=1 ;;
    --delete-models) DELETE_MODELS=1 ;;
    --delete-audit-log) DELETE_AUDIT_LOG=1 ;;
    --remove-k3s)    REMOVE_K3S=1 ;;
    -h|--help)
      sed -n '2,12p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *) die "Unknown option: $1" ;;
  esac
  shift
done

echo "This will delete the Podded stack in namespace '$NS':"
echo "  - all chats, uploaded documents, gateway keys and secrets"
echo "  - the agent service, $ETC_DIR and $STATE_DIR"
if [ "$DELETE_MODELS" -eq 1 ]; then
  echo "  - the downloaded models"
else
  echo "  (downloaded models are kept)"
fi
if [ "$DELETE_AUDIT_LOG" -eq 1 ]; then
  echo "  - the machine's audit log, $AUDIT_DIR"
else
  echo "  (the machine's audit log in $AUDIT_DIR is kept)"
fi
if [ "$REMOVE_K3S" -eq 1 ]; then
  echo "  - k3s itself, and everything else running on it"
fi

if [ "$ASSUME_YES" -ne 1 ]; then
  printf 'Type "yes" to continue: '
  read -r answer
  [ "$answer" = "yes" ] || { echo "Cancelled."; exit 1; }
fi

# First, so the agent cannot re-apply settings while the stack is being removed.
log "Removing the agent service"
if command -v systemctl >/dev/null 2>&1; then
  systemctl disable --now "$AGENT_SERVICE" >/dev/null 2>&1 || true
fi
unit="$SYSTEMD_DIR/$AGENT_SERVICE.service"
[ ! -f "$unit" ] || rm -f -- "$unit"
if command -v systemctl >/dev/null 2>&1; then
  systemctl daemon-reload >/dev/null 2>&1 || true
fi
remove_dir "$AGENT_DIR"
remove_dir "$ETC_DIR"
remove_dir "$STATE_DIR"
if [ "$DELETE_AUDIT_LOG" -eq 1 ]; then
  log "Removing the audit log"
  remove_dir "$AUDIT_DIR"
fi

if helm status "$RELEASE" -n "$NS" >/dev/null 2>&1; then
  log "Removing the helm release"
  helm uninstall "$RELEASE" -n "$NS" >/dev/null
fi

log "Removing secrets"
kubectl -n "$NS" delete secret litellm-secrets --ignore-not-found >/dev/null
for s in $(kubectl -n "$NS" get secrets -o name 2>/dev/null | grep '^secret/key-' || true); do
  kubectl -n "$NS" delete "$s" >/dev/null
done

if [ "$DELETE_MODELS" -eq 1 ]; then
  log "Removing the namespace (this deletes the model disk)"
  kubectl delete namespace "$NS" --ignore-not-found >/dev/null
else
  log "Keeping the model disk (namespace '$NS' stays)"
fi

if [ "$REMOVE_K3S" -eq 1 ]; then
  if [ -x /usr/local/bin/k3s-uninstall.sh ]; then
    log "Removing k3s"
    /usr/local/bin/k3s-uninstall.sh
  else
    warn "k3s-uninstall.sh not found: is k3s installed on this machine?"
  fi
fi

log "Done"
