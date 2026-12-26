#!/usr/bin/env bash
# Live test of the egress proxy (#148) on a real k3s machine. Not run by CI: it needs a cluster, and the
# cluster needs the internet. CI runs the same image and files in Docker, for two roles, one of them
# routed to the secret broker (pod/tests/smoke.py); this test adds Kubernetes (the NetworkPolicy, the
# mounts, the reload when the roles change) and more refusals (another role's host, another port, plain
# HTTP, an IP address). It applies the chart's workspace stack (helm template | kubectl apply),
# the objects the agent generates for two roles, and a test pod for one of them, then checks from
# that pod:
#   - an allowed host works through the proxy; any other host, the other role's host, another port,
#     plain HTTP and wrong credentials are refused;
#   - connections that skip the proxy are blocked by the NetworkPolicy;
#   - the proxy's log shows both outcomes with the pod's id;
#   - application secrets (#299, ADR 17): the role holds one bound to httpbin.org, whose value only the
#     secret broker has. The pod's placeholder, sent to httpbin.org, arrives there as the value (httpbin
#     echoes the headers it received), through the broker; the pod's environment has only the
#     placeholder, and the broker's log names the secret and never the value.
# It deletes the three namespaces at the end (KEEP=1 keeps them). Use a test machine, not a client's.
#
# Usage (from the repository root, with helm, python3 and OpenSSL 3 on this machine; on macOS set
# PRIVATE_AI_OPENSSL to Homebrew's openssl@3). The machine must be able to pull the catalog's
# pod-secret-broker image:
#   KUBECTL="multipass exec pod-spike -- sudo k3s kubectl" installer/tests/live-egress-proxy.sh
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
read -r -a kubectl <<<"${KUBECTL:-kubectl}"
k() { "${kubectl[@]}" "$@"; }
PODS=private-ai-pods
PROXY=private-ai-egress
BROKER=private-ai-broker
CURL_IMAGE=curlimages/curl:8.17.0@sha256:935d9100e9ba842cdb060de42472c7ca90cfe9a7c96e4dacb55e79e560b3ff40
fails=0
check() { if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1: expected '$3', got '$2'"; fails=$((fails+1)); fi; }
cleanup() {
  if [ "${KEEP:-}" = 1 ]; then echo "kept namespaces $PODS, $PROXY and $BROKER"; return; fi
  k delete namespace "$PODS" "$PROXY" "$BROKER" --ignore-not-found --wait=false >/dev/null || true
}
trap cleanup EXIT

echo "== the chart's workspace stack"
helm template t "$ROOT/installer/chart" -n private-ai --set stack=workspaces | k apply -f - >/dev/null

echo "== what the agent generates, and a test pod for alice-backend"
VALUE="sk_live_test_$(python3 -c 'import secrets; print(secrets.token_hex(16))')"
python3 - "$CURL_IMAGE" "$VALUE" <<'EOF' | k apply -f - >/dev/null
import json, os, sys
sys.path.insert(0, "agent")
import pods
import private_ai_agent as agent
import secret_broker

settings = {
    "roles": [
        {"alias": "backend", "repos": [], "tools": [], "mounts": [],
         "egressHosts": ["api.anthropic.com", "github.com", "httpbin.org"]},
        {"alias": "data", "repos": [], "tools": [], "mounts": [], "egressHosts": ["pypi.org"]},
    ],
    "pods": [
        {"id": "alice-backend", "role": "backend", "owner": "Alice", "state": "running",
         "developerKeys": ["ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGq3b6Zt9g1yC0Qq4bq8cEJ0r2Tz3G7wK1Lw5n9X0aBc"]},
        {"id": "bob-data", "role": "data", "owner": "Bob", "state": "running",
         "developerKeys": ["ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIB7wQ2e9rT4yU6iO8pA1sD3fG5hJ7kL9zX0cV2bN4mQs"]},
    ],
}
# One application secret for backend, bound to httpbin.org, which echoes the headers it receives. Its
# value is the one this test made: as if set on the machine with `secret set` (ADR 17 §7).
settings["applicationSecrets"] = [{"name": "LIVE_KEY", "placeholder": "podded_placeholder_" + "live" * 8,
                                   "boundHosts": ["httpbin.org"], "roles": ["backend"]}]
agent.validate_workspace_settings(settings)
key = os.urandom(32)
plan = secret_broker.plan(settings, secret_broker.from_machine(
    {"LIVE_KEY": {"destination": ["httpbin.org"], "value": sys.argv[2]}}))
authority = secret_broker.make_authority("httpbin.org", os.environ.get("PRIVATE_AI_OPENSSL", "openssl"))
catalog = json.load(open("dashboard/lib/tool-catalog.data.json"))
objects = agent.render_egress(settings, key, routes=plan.routes)
# Applied here for brevity, where the agent creates the Secrets holding the value and the authority.
objects += secret_broker.render(plan, settings, proxy_token=lambda pod_id: agent._pod_token(key, pod_id),
                                image=pods.image_reference(catalog, catalog["secretBroker"], allow_unpinned=True),
                                authorities={"httpbin.org": authority[0]}, pods_namespace="private-ai-pods")
objects.append(secret_broker.render_authorities({"httpbin.org": authority}))
given = secret_broker.pod_secrets(plan, {"httpbin.org": authority[0]})["backend"]
objects.append({
    "apiVersion": "v1", "kind": "Pod",
    "metadata": {"name": "egress-test", "namespace": "private-ai-pods", "labels": {"podded.io/pod": "alice-backend"}},
    "spec": {
        "automountServiceAccountToken": False,
        "securityContext": {"runAsNonRoot": True, "runAsUser": 1001, "runAsGroup": 1001,
                            "seccompProfile": {"type": "RuntimeDefault"}},
        "containers": [{
            "name": "curl", "image": sys.argv[1], "command": ["sleep", "3600"],
            "env": agent.egress_proxy_env("alice-backend") + given["env"],
            "securityContext": {"allowPrivilegeEscalation": False, "capabilities": {"drop": ["ALL"]}},
            "volumeMounts": [{"name": secret_broker.TRUST_VOLUME, "mountPath": secret_broker.TRUST_MOUNT,
                              "readOnly": True}],
        }],
        "volumes": [{"name": secret_broker.TRUST_VOLUME,
                     "configMap": {"name": secret_broker.TRUST_CONFIG_MAP}}],
    },
})
print(json.dumps({"apiVersion": "v1", "kind": "List", "items": objects}))
EOF

k -n "$PROXY" rollout status deploy/egress-proxy --timeout=180s >/dev/null
k -n "$BROKER" rollout status deploy/secret-broker --timeout=180s >/dev/null
k -n "$PODS" wait --for=condition=Ready pod/egress-test --timeout=180s >/dev/null

# curl in the test pod: prints curl's error if any, then the HTTP code (000: no answer).
from_pod() { k -n "$PODS" exec egress-test -- sh -c "curl -sS -o /dev/null -w '%{http_code}' --max-time 8 $1 2>&1" 2>/dev/null || true; }

# The agent's role files reach the proxy within about a minute (ConfigMap sync), then Squid reloads.
echo "== waiting for the proxy to load the role files"
for _ in $(seq 1 30); do
  [ "$(from_pod https://api.anthropic.com/)" = 404 ] && break
  sleep 5
done

echo "== from the pod (role backend)"
check "allowed host through the proxy" "$(from_pod https://api.anthropic.com/)" "404"
check "another allowed host" "$(from_pod https://github.com/ | grep -c '^[23]0[0-9]$')" "1"
check "any other host is refused" "$(from_pod https://example.com/ | grep -o 'response 403')" "response 403"
check "the other role's host is refused" "$(from_pod https://pypi.org/ | grep -o 'response 403')" "response 403"
check "an allowed host on another port is refused" "$(from_pod https://github.com:22/ | grep -o 'response 403')" "response 403"
check "plain HTTP is refused" "$(from_pod http://github.com/)" "403"
check "an allowed host's IP is refused" "$(from_pod 'https://140.82.112.3/ -k' | grep -o 'response 403')" "response 403"
check "wrong credentials are refused" \
  "$(from_pod "https://api.anthropic.com/ --proxy http://alice-backend:wrong@egress-proxy.$PROXY.svc.cluster.local:3128" | grep -o 'response 407')" \
  "response 407"
check "another pod's name with this pod's token is refused" \
  "$(from_pod "https://pypi.org/ --proxy http://bob-data:\$EGRESS_PROXY_TOKEN@egress-proxy.$PROXY.svc.cluster.local:3128" | grep -o 'response 407')" \
  "response 407"
check "an allowed host, skipping the proxy, is blocked" "$(from_pod "--noproxy '*' https://api.anthropic.com/" | tail -1)" "000"
check "an address, skipping the proxy, is blocked" "$(from_pod "--noproxy '*' https://1.1.1.1/" | tail -1)" "000"
check "the Kubernetes API is blocked" "$(from_pod "--noproxy '*' -k https://kubernetes.default.svc/" | tail -1)" "000"

echo "== the proxy's log"
log="$(k -n "$PROXY" logs deploy/egress-proxy)"
check "an allowed connection, with the pod's id" \
  "$(grep -c 'pod=alice-backend .* CONNECT github.com:443 TCP_TUNNEL/200' <<<"$log")" "1"
check "a refused connection, with the pod's id" "$(grep -c 'pod=alice-backend .* CONNECT example.com:443 TCP_DENIED/403' <<<"$log")" "1"
grep 'pod=' <<<"$log" | tail -12

echo "== application secrets (#299): the placeholder goes out, the value arrives"
# The pod trusts the broker's authority for httpbin.org: curl's own bundle is that file alone, which
# also shows the answer came through the broker. httpbin echoes the headers it received. Quoted so the
# pod's shell expands its own variables.
# shellcheck disable=SC2016
echoed="$(k -n "$PODS" exec egress-test -- sh -c 'curl -sS --max-time 15 --cacert /etc/pod-trust/authorities.pem -H "Authorization: Bearer $LIVE_KEY" https://httpbin.org/headers' 2>&1 || true)"
check "the bound host received the value" "$(grep -c "Bearer $VALUE" <<<"$echoed")" "1"
check "the bound host never saw the placeholder" "$(grep -c 'podded_placeholder_' <<<"$echoed" || true)" "0"
# shellcheck disable=SC2016
check "the pod's environment holds the placeholder, never the value" \
  "$(k -n "$PODS" exec egress-test -- sh -c 'env | grep -c "$0"' "$VALUE" 2>/dev/null || true)" "0"
broker_log="$(k -n "$BROKER" logs deploy/secret-broker)"
check "the broker logged the request, naming the secret" \
  "$(grep -c 'pod=alice-backend host=httpbin.org method=GET secret=LIVE_KEY outcome=sent status=200' <<<"$broker_log")" "1"
check "the broker's log never holds the value" "$(grep -c "$VALUE" <<<"$broker_log" || true)" "0"

[ "$fails" -eq 0 ] || { echo "$fails check(s) failed"; exit 1; }
echo "all passed"
