#!/usr/bin/env bash
# Shared helpers, sourced by the other scripts. Not meant to be run directly.

NS="${NS:-private-ai}"
RELEASE="${RELEASE:-private-ai}"
# Workspace mode: where the pods run (workspaces.namespace in the chart) and the egress proxy's
# namespace (workspaces.egressProxy.namespace). The installed chart's values win over these.
PODS_NS="private-ai-pods"
EGRESS_NS="private-ai-egress"
# The model gateway's namespace (workspaces.gateway.namespace in the chart, #186, ADR 11).
GATEWAY_NS="private-ai-gateway"
# Previews (#236): their namespace and the tunnel's (workspaces.previews in the chart).
PREVIEWS_NS="private-ai-previews"
TUNNEL_NS="private-ai-tunnel"

log()  { printf '==> %s\n' "$*"; }
warn() { printf 'WARNING: %s\n' "$*" >&2; }
die()  { printf 'ERROR: %s\n' "$*" >&2; exit 1; }

# Use k3s's kubeconfig when the user has none of their own (needs read access).
use_kubeconfig() {
  if [ -z "${KUBECONFIG:-}" ] && [ ! -f "${HOME:-/nonexistent}/.kube/config" ] \
     && [ -r /etc/rancher/k3s/k3s.yaml ]; then
    export KUBECONFIG=/etc/rancher/k3s/k3s.yaml
  fi
}

# Does this machine itself have internet? Without it, a connection that fails proves nothing.
machine_has_internet() { curl -s -o /dev/null --max-time 6 https://1.1.1.1 2>/dev/null; }

# The gateway's admin key (used only by these scripts, never by the chat app).
master_key() {
  kubectl -n "$NS" get secret litellm-secrets -o jsonpath='{.data.LITELLM_MASTER_KEY}' | base64 -d
}

# --- Private tunnel to the gateway ------------------------------------------
# The gateway is not opened on the machine's network. The scripts reach it
# through "kubectl port-forward", which only listens on 127.0.0.1.
PF_PID=""
LITELLM_URL=""

pf_stop() {
  if [ -n "$PF_PID" ]; then
    kill "$PF_PID" 2>/dev/null || true
    PF_PID=""
  fi
}

# Starts the tunnel and waits until the gateway answers. Returns 1 on timeout.
pf_start() {
  local port
  port="$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1])')"
  LITELLM_URL="http://127.0.0.1:${port}"
  kubectl -n "$NS" port-forward svc/litellm "${port}:4000" >/dev/null 2>&1 &
  PF_PID=$!
  for _ in $(seq 1 90); do
    if curl -sf --max-time 3 "$LITELLM_URL/health/liveliness" >/dev/null 2>&1; then
      return 0
    fi
    # the tunnel exits if the pod is not ready yet: start it again
    if ! kill -0 "$PF_PID" 2>/dev/null; then
      kubectl -n "$NS" port-forward svc/litellm "${port}:4000" >/dev/null 2>&1 &
      PF_PID=$!
    fi
    sleep 2
  done
  return 1
}
