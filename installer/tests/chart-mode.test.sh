#!/usr/bin/env bash
# Checks the chart's two stacks: `stack: chat` (the default) renders the chat app and its models,
# `stack: workspaces` renders only the pods namespace, the egress proxy, the git relay's namespace,
# the secret broker's, the agent actions collector's, the MCP relay's, the model gateway, the previews' namespaces with their tunnel and router, and their lockdown.
# Usage: tests/chart-mode.test.sh   (the chart rendering needs helm; it is skipped without)
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CHART="$HERE/../chart"
fails=0
check() { if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1: expected '$3', got '$2'"; fails=$((fails+1)); fi; }

check "chat is the default stack" "$(awk '/^stack:/ {print $2}' "$CHART/values.yaml")" "chat"

if ! command -v helm >/dev/null; then
  echo "skip chart rendering (helm not installed)"
  exit 0
fi

kinds() { grep '^kind:' | sort | uniq -c | awk '{print $3"="$1}' | paste -sd' ' -; }
names() { awk '/^kind:/ {k=$2} /^  name:/ && k {print k"/"$2; k=""}' | sort | paste -sd' ' -; }
policy() { awk -v n="$1" 'BEGIN{RS="---"} $0 ~ "name: "n"\n" {print}'; }
# The document whose kind is $1 and name is $2.
doc() { awk -v k="$1" -v n="$2" 'BEGIN{RS="---"} $0 ~ "kind: "k"\n" && $0 ~ "\n  name: "n"\n" {print}'; }

chat="$(helm template t "$CHART" -n private-ai)"
for d in ollama litellm litellm-db open-webui; do
  check "chat: deployment $d is rendered" "$(names <<<"$chat" | grep -c "Deployment/$d\b")" "1"
done
check "chat: the lockdown policies are unchanged" \
  "$(grep -A3 '^kind: NetworkPolicy' <<<"$chat" | awk '/name:/ {print $2}' | paste -sd' ' -)" \
  "default-deny-egress allow-dns webui-to-litellm litellm-to-backends ollama-only-from-litellm db-only-from-litellm"
check "chat: no pods namespace" "$(names <<<"$chat" | grep -c 'Namespace/' || true)" "0"

ws="$(helm template t "$CHART" -n private-ai --set stack=workspaces)"
check "workspaces: the pods namespace, the egress proxy, the git relay, the broker, the collector, the MCP relay, the gateway, previews and policies" \
  "$(kinds <<<"$ws")" \
  "ConfigMap=1 Deployment=5 Namespace=9 NetworkPolicy=26 PersistentVolumeClaim=1 PriorityClass=1 ResourceQuota=1 Service=8"
# No chat app and no model hosted on the machine. LiteLLM is here, as the model gateway, and Ollama
# is not: nothing serves a model on this machine.
check "workspaces: no chat service and no model server" \
  "$(grep -c 'ollama\|open-webui' <<<"$ws" || true)" "0"
check "workspaces: the namespaces" "$(names <<<"$ws" | grep -o 'Namespace/[a-z-]*' | paste -sd' ' -)" \
  "Namespace/private-ai-actions Namespace/private-ai-broker Namespace/private-ai-egress Namespace/private-ai-gateway Namespace/private-ai-git Namespace/private-ai-mcp Namespace/private-ai-pods Namespace/private-ai-previews Namespace/private-ai-tunnel"
check "workspaces: every namespace runs under Pod Security restricted" \
  "$(grep -c 'pod-security.kubernetes.io/enforce: restricted' <<<"$ws")" "9"
check "workspaces: three policies in the pods namespace" \
  "$(grep -A4 '^kind: NetworkPolicy' <<<"$ws" | grep -c 'namespace: private-ai-pods')" "3"
deny="$(policy default-deny-egress <<<"$ws")"
check "workspaces: egress is denied to every pod" "$(grep -c 'podSelector: {}' <<<"$deny")" "1"
check "workspaces: the deny has no allow rule" "$(grep -c 'egress:' <<<"$deny" || true)" "0"
check "workspaces: ingress is denied too" "$(policy default-deny-ingress <<<"$ws" | grep -c 'Ingress')" "1"
check "workspaces: name lookups are allowed" "$(policy allow-dns <<<"$ws" | grep -c 'port: 53')" "2"

# The egress proxy (#148, ADR 6).
proxy="$(doc Deployment egress-proxy <<<"$ws")"
check "proxy: in its own namespace" "$(grep -c 'namespace: private-ai-egress' <<<"$proxy")" "1"
check "proxy: the pinned Squid image" "$(grep -c 'image: ubuntu/squid:[0-9.]*-[0-9.]*_edge@sha256:' <<<"$proxy")" "1"
check "proxy: runs as non-root" "$(grep -c 'runAsNonRoot: true' <<<"$proxy")" "1"
check "proxy: read-only root filesystem, no capability" \
  "$(grep -cE 'readOnlyRootFilesystem: true|allowPrivilegeEscalation: false|drop: \["ALL"\]' <<<"$proxy")" "3"
check "proxy: no Kubernetes API token" "$(grep -c 'automountServiceAccountToken: false' <<<"$proxy")" "1"
check "proxy: the role files and tokens of the agent and the self-check are optional mounts" \
  "$(grep -B1 'optional: true' <<<"$proxy" | grep -cE 'name: egress-proxy-(roles|tokens|selfcheck)$')" "4"
check "proxy: one tokens file per writer" "$(grep -cE 'path: (agent|selfcheck)$' <<<"$proxy")" "2"
check "proxy: the chart never writes the agent's objects" \
  "$(names <<<"$ws" | grep -cE '/egress-proxy-(roles|tokens)$' || true)" "0"
conf="$(doc ConfigMap egress-proxy-config <<<"$ws")"
check "proxy: CONNECT to port 443 only" "$(grep -cE 'http_access deny !(CONNECT|https_port)$' <<<"$conf")" "2"
check "proxy: a pod must give its credentials" "$(grep -c 'http_access deny !pod$' <<<"$conf")" "1"
check "proxy: the tokens are read from a directory, not one file" \
  "$(grep -c 'check-pod-token /etc/squid/podded-tokens$' <<<"$conf")" "1"
check "proxy: refuses what no role allows" "$(grep -c 'http_access deny all$' <<<"$conf")" "1"
check "proxy: logs each connection with the pod's id" "$(grep -c 'logformat podded .*pod=%un .*%Ss/%>Hs' <<<"$conf")" "1"
check "proxy: the service listens on 3128" "$(doc Service egress-proxy <<<"$ws" | grep -c 'port: 3128')" "1"
proxy_deny="$(policy default-deny <<<"$ws")"
check "proxy namespace: everything denied by default" \
  "$(grep -cE 'namespace: private-ai-egress|policyTypes: \["Ingress", "Egress"\]' <<<"$proxy_deny")" "2"
from_pods="$(policy proxy-from-pods <<<"$ws")"
# Every `from` names the pods namespace or the previews' (#236), and no other.
check "proxy: accepts only the pods and the previews namespaces" \
  "$(grep -A1 'kubernetes.io/metadata.name' <<<"$from_pods" | grep -cE 'private-ai-(pods|previews)$')" \
  "$(grep -c 'kubernetes.io/metadata.name' <<<"$from_pods")"
check "proxy: accepts a preview, by the label the agent gives it, in the previews namespace" \
  "$(grep -A4 'name: private-ai-previews$' <<<"$from_pods" | grep -c 'key: podded/preview-id')" "1"
check "proxy: and the self-check's own test preview" \
  "$(grep -A4 'name: private-ai-previews$' <<<"$from_pods" | grep -c 'key: podded.io/pod')" "1"
check "proxy: on 3128 only" \
  "$(grep -E '^ *port:' <<<"$from_pods" | awk '{print $2}' | sort -u | paste -sd' ' -)" "3128"
# The label a real pod carries (agent/pods.py POD_ID_LABEL). Accepting only the self-check's own
# label let the check pass while every real pod was refused by the namespace's default deny.
check "proxy: accepts a real pod, by the label the agent gives it" \
  "$(grep -c 'key: podded/pod-id' <<<"$from_pods")" "1"
check "proxy: still accepts the self-check's own pod" \
  "$(grep -A4 'name: private-ai-pods$' <<<"$from_pods" | grep -c 'key: podded.io/pod')" "1"
out="$(policy proxy-to-internet <<<"$ws")"
check "proxy: reaches the internet on 443 only (and DNS)" \
  "$(grep -E '^ *port:' <<<"$out" | awk '{print $2}' | paste -sd' ' -)" "53 53 443"
check "proxy: never a private network or metadata" \
  "$(awk '/except:/ {f=1; next} f && /- / {print $2} f && !/- / {f=0}' <<<"$out" | paste -sd' ' -)" \
  "10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 100.64.0.0/10 169.254.0.0/16"
check "chat: no egress proxy" "$(grep -c 'egress-proxy' <<<"$chat" || true)" "0"

# The git relay (#150, ADR 8): the agent deploys it (its image is in the tool catalog) and writes its
# objects; the chart gives it a namespace, a Service and a lockdown.
relay_svc="$(doc Service git-relay <<<"$ws")"
check "relay: the service listens on 9419 in its own namespace" \
  "$(grep -cE 'namespace: private-ai-git|port: 9419|app: git-relay' <<<"$relay_svc")" "3"
check "relay: the chart never writes the agent's objects or the keys" \
  "$(names <<<"$ws" | grep -cE 'Deployment/git-relay|/git-keys|/git-relay-pods' || true)" "0"
check "relay namespace: everything denied by default" \
  "$(policy git-default-deny <<<"$ws" | grep -cE 'namespace: private-ai-git|policyTypes: \["Ingress", "Egress"\]')" "2"
relay_in="$(policy relay-from-pods <<<"$ws")"
check "relay: accepts only the pods namespace's pods and the previews" \
  "$(grep -A1 'kubernetes.io/metadata.name' <<<"$relay_in" | grep -cE 'private-ai-(pods|previews)$')" "2"
check "relay: a preview, by the label the agent gives it" \
  "$(grep -A4 'name: private-ai-previews$' <<<"$relay_in" | grep -c 'key: podded/preview-id')" "1"
check "relay: from a pod of the agent only, in the pods namespace" \
  "$(grep -A4 'name: private-ai-pods$' <<<"$relay_in" | grep -c 'key: podded/pod-id')" "1"
check "relay: on 9419 only" \
  "$(grep -E '^ *port:' <<<"$relay_in" | awk '{print $2}' | sort -u | paste -sd' ' -)" "9419"
relay_out="$(policy relay-to-hosts <<<"$ws")"
check "relay: reaches the repositories' hosts over SSH only (and DNS)" \
  "$(grep -E '^ *port:' <<<"$relay_out" | awk '{print $2}' | paste -sd' ' -)" "53 53 22"
check "relay: never a private network or metadata" \
  "$(awk '/except:/ {f=1; next} f && /- / {print $2} f && !/- / {f=0}' <<<"$relay_out" | paste -sd' ' -)" \
  "10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 100.64.0.0/10 169.254.0.0/16"
check "chat: no git relay" "$(grep -c 'git-relay\|private-ai-git' <<<"$chat" || true)" "0"

# The secret broker (#299, ADR 17 §9): the agent deploys it and writes its objects; the chart gives it a
# namespace, a Service and a lockdown. The egress proxy reaches it through a policy the agent writes.
broker_svc="$(doc Service secret-broker <<<"$ws")"
check "broker: the service listens on 3129 in its own namespace" \
  "$(grep -cE 'namespace: private-ai-broker|port: 3129|app: secret-broker' <<<"$broker_svc")" "3"
check "broker: the chart never writes the agent's objects, the values or the authorities" \
  "$(names <<<"$ws" | grep -cE 'Deployment/secret-broker|/secret-broker-|/egress-proxy-to-secret-broker' || true)" "0"
check "broker namespace: everything denied by default" \
  "$(policy broker-default-deny <<<"$ws" | grep -cE 'namespace: private-ai-broker|podSelector: \{\}|policyTypes: \["Ingress", "Egress"\]')" "3"
broker_in="$(policy broker-from-proxy <<<"$ws")"
check "broker: accepts the egress proxy only" \
  "$(grep -A1 'kubernetes.io/metadata.name' <<<"$broker_in" | grep -c 'private-ai-egress$')" "1"
check "broker: from no other namespace" "$(grep -c 'kubernetes.io/metadata.name' <<<"$broker_in")" "1"
check "broker: from the proxy's pods only, on 3129 only" \
  "$(grep -cE 'app: egress-proxy$|port: 3129$' <<<"$broker_in")" "2"
broker_out="$(policy broker-to-hosts <<<"$ws")"
check "broker: reaches the bound hosts over HTTPS only (and DNS)" \
  "$(grep -E '^ *port:' <<<"$broker_out" | awk '{print $2}' | paste -sd' ' -)" "53 53 443"
check "broker: never a private network or metadata" \
  "$(awk '/except:/ {f=1; next} f && /- / {print $2} f && !/- / {f=0}' <<<"$broker_out" | paste -sd' ' -)" \
  "10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 100.64.0.0/10 169.254.0.0/16"
check "proxy: gains no way to the broker from the chart (the agent adds it while the broker runs)" \
  "$(policy proxy-to-internet <<<"$ws" | grep -c 'private-ai-broker' || true)" "0"
check "chat: no secret broker" "$(grep -c 'secret-broker\|private-ai-broker' <<<"$chat" || true)" "0"

# The agent actions collector (#316, ADR 18): the agent deploys it and writes the pods it accepts; the chart
# gives it a namespace, a Service and a lockdown. It reaches nothing: pods send to it, nothing is sent back.
actions_svc="$(doc Service agent-actions <<<"$ws")"
check "collector: the service listens on 4318 in its own namespace" \
  "$(grep -cE 'namespace: private-ai-actions|port: 4318|app: agent-actions' <<<"$actions_svc")" "3"
check "collector: the chart never writes the agent's objects" \
  "$(names <<<"$ws" | grep -cE 'Deployment/agent-actions|/agent-actions-pods' || true)" "0"
check "collector namespace: everything denied by default" \
  "$(policy actions-default-deny <<<"$ws" | grep -cE 'namespace: private-ai-actions|podSelector: \{\}|policyTypes: \["Ingress", "Egress"\]')" "3"
actions_in="$(policy collector-from-pods <<<"$ws")"
check "collector: accepts only the pods namespace's pods" \
  "$(grep -A1 'kubernetes.io/metadata.name' <<<"$actions_in" | grep -c 'private-ai-pods$')" "1"
check "collector: from no other namespace" "$(grep -c 'kubernetes.io/metadata.name' <<<"$actions_in")" "1"
check "collector: from a pod of the agent only, on 4318 only" \
  "$(grep -cE 'key: podded/pod-id$|port: 4318$' <<<"$actions_in")" "2"
check "collector: may open no connection (no egress rule anywhere in its namespace)" \
  "$(awk 'BEGIN{RS="---"} /namespace: private-ai-actions/ && /egress:/' <<<"$ws" | grep -c 'egress:' || true)" "0"
check "chat: no collector" "$(grep -c 'agent-actions\|private-ai-actions' <<<"$chat" || true)" "0"

# The MCP relay (#346, ADR 19): the agent deploys it and writes the pods it accepts and the servers' tokens;
# the chart gives it a namespace, a Service and a lockdown. Only the pods reach it; it opens HTTPS only.
mcp_svc="$(doc Service mcp-relay <<<"$ws")"
check "MCP relay: the service listens on 8000 in its own namespace" \
  "$(grep -cE 'namespace: private-ai-mcp|port: 8000|app: mcp-relay' <<<"$mcp_svc")" "3"
check "MCP relay: the chart never writes the agent's objects" \
  "$(names <<<"$ws" | grep -cE 'Deployment/mcp-relay|/mcp-relay-pods|/mcp-relay-servers' || true)" "0"
check "MCP relay namespace: everything denied by default" \
  "$(policy mcp-default-deny <<<"$ws" | grep -cE 'namespace: private-ai-mcp|podSelector: \{\}|policyTypes: \["Ingress", "Egress"\]')" "3"
mcp_in="$(policy mcp-relay-from-pods <<<"$ws")"
check "MCP relay: accepts only the pods namespace's pods" \
  "$(grep -A1 'kubernetes.io/metadata.name' <<<"$mcp_in" | grep -c 'private-ai-pods$')" "1"
check "MCP relay: from no other namespace" "$(grep -c 'kubernetes.io/metadata.name' <<<"$mcp_in")" "1"
check "MCP relay: from a pod of the agent only, on 8000 only" \
  "$(grep -cE 'key: podded/pod-id$|port: 8000$' <<<"$mcp_in")" "2"
mcp_out="$(policy mcp-relay-to-servers <<<"$ws")"
check "MCP relay: reaches its servers over HTTPS only (and DNS)" \
  "$(grep -E '^ *port:' <<<"$mcp_out" | awk '{print $2}' | paste -sd' ' -)" "53 53 443"
check "MCP relay: never a private network or metadata" \
  "$(awk '/except:/ {f=1; next} f && /- / {print $2} f && !/- / {f=0}' <<<"$mcp_out" | paste -sd' ' -)" \
  "10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 100.64.0.0/10 169.254.0.0/16"
check "chat: no MCP relay" "$(grep -c 'mcp-relay\|private-ai-mcp' <<<"$chat" || true)" "0"

# The model gateway (#186, ADR 11): the chart deploys LiteLLM and its database; the agent writes the
# configuration, the client's provider key and the pods' virtual keys.
gw="$(doc Deployment gateway <<<"$ws")"
check "gateway: in its own namespace" "$(grep -c 'namespace: private-ai-gateway' <<<"$gw")" "1"
check "gateway: the pinned LiteLLM image" \
  "$(grep -c 'image: ghcr.io/berriai/litellm-database:v[0-9.]*@sha256:' <<<"$gw")" "1"
check "gateway: runs as non-root, with no capability and no API token" \
  "$(grep -cE 'runAsNonRoot: true|allowPrivilegeEscalation: false|drop: \["ALL"\]|automountServiceAccountToken: false' <<<"$gw")" "4"
check "gateway: reads the configuration the agent writes, which may not be there yet" \
  "$(grep -A2 'name: gateway-config' <<<"$gw" | grep -c 'optional: true')" "1"
check "gateway: the provider key is a Secret, optional until a client sets one" \
  "$(grep -A3 'name: gateway-provider' <<<"$gw" | grep -c 'optional: true')" "1"
check "gateway: its admin key, salt and database password come from the machine" \
  "$(grep -c 'name: gateway-secrets' <<<"$gw")" "3"
check "gateway: the chart never writes the agent's objects or the machine's secrets" \
  "$(names <<<"$ws" | grep -cE '/gateway-(config|provider|secrets)$' || true)" "0"
check "gateway: the service listens on 4000" "$(doc Service gateway <<<"$ws" | grep -c 'port: 4000')" "1"
check "gateway: its database keeps its own volume" \
  "$(names <<<"$ws" | grep -c 'PersistentVolumeClaim/gateway-db-data')" "1"
gw_deny="$(policy gateway-default-deny <<<"$ws")"
check "gateway namespace: everything denied by default" \
  "$(grep -cE 'namespace: private-ai-gateway|policyTypes: \["Ingress", "Egress"\]' <<<"$gw_deny")" "2"
gw_in="$(policy gateway-from-pods <<<"$ws")"
check "gateway: accepts only the pods namespace's pods" \
  "$(grep -A1 'kubernetes.io/metadata.name' <<<"$gw_in" | grep -c 'private-ai-pods')" "1"
check "gateway: from a pod of the agent only" "$(grep -c 'key: podded/pod-id' <<<"$gw_in")" "1"
check "gateway: on 4000 only" "$(grep -c 'port: 4000' <<<"$gw_in")" "1"
gw_out="$(policy gateway-to-provider <<<"$ws")"
check "gateway: reaches the provider over HTTPS only (and DNS, and its database)" \
  "$(grep -E '^ *port:' <<<"$gw_out" | awk '{print $2}' | paste -sd' ' -)" "53 53 5432 443"
check "gateway: never a private network or metadata" \
  "$(awk '/except:/ {f=1; next} f && /- / {print $2} f && !/- / {f=0}' <<<"$gw_out" | paste -sd' ' -)" \
  "10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 100.64.0.0/10 169.254.0.0/16"
check "gateway: its database only accepts the gateway" \
  "$(policy gateway-db-only-from-gateway <<<"$ws" | grep -c 'app: gateway$')" "1"

noneGw="$(helm template t "$CHART" -n private-ai --set stack=workspaces --set workspaces.gateway.enabled=false)"
check "gateway: switched off at install, nothing of it is rendered" \
  "$(grep -ci 'gateway' <<<"$noneGw" || true)" "0"
check "chat: no model gateway namespace" "$(grep -c 'private-ai-gateway' <<<"$chat" || true)" "0"

# Previews (#236, docs/specs/previews.md §6.1, §6.6 to §6.8): two namespaces, a priority below the
# pods', a memory quota, the tunnel and our own router. The agent makes each preview's objects.
check "previews namespace: everything denied by default" \
  "$(policy previews-default-deny <<<"$ws" | grep -cE 'namespace: private-ai-previews|podSelector: \{\}|policyTypes: \["Ingress", "Egress"\]')" "3"
check "previews namespace: only that policy (each preview's own comes from the agent)" \
  "$(grep -A4 '^kind: NetworkPolicy' <<<"$ws" | grep -c 'namespace: private-ai-previews')" "1"
check "pods namespace: gains nothing for previews" \
  "$(grep -A4 '^kind: NetworkPolicy' <<<"$ws" | grep -c 'namespace: private-ai-pods')" "3"
prio="$(doc PriorityClass podded-preview <<<"$ws")"
check "priority: below the pods' (0), and never preempts" \
  "$(grep -cE '^value: -[0-9]+$|^preemptionPolicy: Never$|^globalDefault: false$' <<<"$prio")" "3"
quota="$(doc ResourceQuota previews <<<"$ws")"
check "quota: on the previews namespace" "$(grep -c 'namespace: private-ai-previews' <<<"$quota")" "1"
check "quota: caps the previews' memory, requested and limit" \
  "$(grep -cE 'requests.memory: 4Gi|limits.memory: 4Gi' <<<"$quota")" "2"
sized="$(helm template t "$CHART" -n private-ai --set stack=workspaces --set workspaces.previews.quota=3900Mi)"
check "quota: the size install.sh gives (25% of the machine's memory)" \
  "$(doc ResourceQuota previews <<<"$sized" | grep -cE 'requests.memory: 3900Mi|limits.memory: 3900Mi')" "2"

cfd="$(doc Deployment cloudflared <<<"$ws")"
check "tunnel: cloudflared in the tunnel's namespace" "$(grep -c 'namespace: private-ai-tunnel' <<<"$cfd")" "1"
check "tunnel: the pinned cloudflared image" \
  "$(grep -c 'image: cloudflare/cloudflared:[0-9.]*@sha256:' <<<"$cfd")" "1"
check "tunnel: zero replicas without a token" "$(grep -c '^  replicas: 0$' <<<"$cfd")" "1"
check "tunnel: the token comes from its Secret, never an argument" \
  "$(grep -A5 'name: TUNNEL_TOKEN' <<<"$cfd" | grep -cE 'name: cloudflare-tunnel|key: token')" "2"
check "tunnel: no token on the command line" "$(grep -c -- '--token' <<<"$cfd" || true)" "0"
check "tunnel: runs as non-root, with no capability and no API token" \
  "$(grep -cE 'runAsNonRoot: true|allowPrivilegeEscalation: false|readOnlyRootFilesystem: true|drop: \["ALL"\]|automountServiceAccountToken: false' <<<"$cfd")" "5"
check "tunnel: the chart never writes the token" "$(names <<<"$ws" | grep -c 'Secret/' || true)" "0"

router="$(doc Deployment preview-router <<<"$ws")"
check "router: in the tunnel's namespace" "$(grep -c 'namespace: private-ai-tunnel' <<<"$router")" "1"
check "router: the pinned Traefik image" "$(grep -c 'image: traefik:v[0-9.]*@sha256:' <<<"$router")" "1"
check "router: zero replicas without a token" "$(grep -c '^  replicas: 0$' <<<"$router")" "1"
check "router: no host port and not on the host's network" \
  "$(grep -cE 'hostPort|hostNetwork' <<<"$router" || true)" "0"
check "router: no Kubernetes API token, so no right at all" \
  "$(grep -c 'automountServiceAccountToken: false' <<<"$router")" "1"
check "router: no Kubernetes provider, only the routes the agent writes" \
  "$(grep -cE 'providers\.kubernetes|providers\.file\.directory=/etc/traefik/routes' <<<"$router")" "1"
check "router: the routes are an optional ConfigMap the chart never writes" \
  "$(grep -A2 'name: preview-routes' <<<"$router" | grep -c 'optional: true')" "1"
check "router: the chart never writes the routes" "$(names <<<"$ws" | grep -c 'ConfigMap/preview-routes' || true)" "0"
check "router: runs as non-root, with no capability" \
  "$(grep -cE 'runAsNonRoot: true|allowPrivilegeEscalation: false|readOnlyRootFilesystem: true|drop: \["ALL"\]' <<<"$router")" "4"
router_svc="$(doc Service preview-router <<<"$ws")"
check "router: its Service is cluster-internal, on port 80" \
  "$(grep -cE 'type: ClusterIP|port: 80$' <<<"$router_svc")" "2"
check "router: nothing in the tunnel's namespace is opened on the machine" \
  "$(grep -cE 'NodePort|LoadBalancer|nodePort' <<<"$cfd$router$router_svc" || true)" "0"

check "tunnel namespace: everything denied by default" \
  "$(policy tunnel-default-deny <<<"$ws" | grep -cE 'namespace: private-ai-tunnel|podSelector: \{\}|policyTypes: \["Ingress", "Egress"\]')" "3"
cfd_out="$(policy cloudflared-out <<<"$ws")"
check "tunnel: cloudflared reaches DNS, Cloudflare (443, 7844 TCP and UDP) and the router" \
  "$(grep -E '^ *(- )?(protocol|port):' <<<"$cfd_out" | awk '{print $NF}' | paste -sd' ' - )" \
  "UDP 53 TCP 53 TCP 443 TCP 7844 UDP 7844 TCP 8000"
check "tunnel: cloudflared never reaches a private network or metadata" \
  "$(awk '/except:/ {f=1; next} f && /- / {print $2} f && !/- / {f=0}' <<<"$cfd_out" | paste -sd' ' -)" \
  "10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 100.64.0.0/10 169.254.0.0/16"
router_in="$(policy router-from-cloudflared <<<"$ws")"
check "router: accepts cloudflared only, on its port" \
  "$(grep -cE 'app: cloudflared|port: 8000' <<<"$router_in")" "2"
router_out="$(policy router-to-previews <<<"$ws")"
check "router: reaches DNS and the previews namespace only" \
  "$(grep 'kubernetes.io/metadata.name' <<<"$router_out" | awk '{print $2}' | sort | paste -sd' ' -)" \
  "kube-system private-ai-previews"
check "router: never the internet" "$(grep -c 'ipBlock' <<<"$router_out" || true)" "0"

nopv="$(helm template t "$CHART" -n private-ai --set stack=workspaces --set workspaces.previews.enabled=false)"
check "previews: switched off, nothing of them is rendered" \
  "$(grep -ciE 'preview|private-ai-tunnel|cloudflared' <<<"$nopv" || true)" "0"
check "chat: nothing of previews" "$(grep -ciE 'preview|private-ai-tunnel|cloudflared' <<<"$chat" || true)" "0"

off="$(helm template t "$CHART" -n private-ai --set stack=workspaces --set lockdown.enabled=false)"
check "workspaces, lockdown off: the namespaces, the proxy, the relay, the broker, the collector, the MCP relay, the gateway and previews stay" \
  "$(kinds <<<"$off")" \
  "ConfigMap=1 Deployment=5 Namespace=9 PersistentVolumeClaim=1 PriorityClass=1 ResourceQuota=1 Service=8"

if helm template t "$CHART" --set stack=other >/dev/null 2>&1; then bad=accepted; else bad=refused; fi
check "an unknown stack is refused" "$bad" "refused"

[ "$fails" = 0 ] || { echo "$fails failed"; exit 1; }
echo "all passed"
