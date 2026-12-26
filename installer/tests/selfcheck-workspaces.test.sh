#!/usr/bin/env bash
# Runs selfcheck.sh in workspace mode against fake kubectl, helm and curl (tests/fakes-selfcheck):
# what it checks from its test pod, what it leaves behind, and that every check fails when the
# protection it is about is removed (#156).
# Usage: tests/selfcheck-workspaces.test.sh
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
STATE="$(mktemp -d)"
trap 'rm -rf "$STATE"' EXIT
export PATH="$HERE/fakes-selfcheck:$PATH" KUBECONFIG=/dev/null PRIVATE_AI_ETC="$STATE/etc"
export FAKE_VALUES_JSON="$STATE/values.json" FAKE_APPLIED="$STATE/applied.yaml" FAKE_DELETED="$STATE/deleted"
# A healthy machine: the lockdown is on, two pods run on it, and it has internet itself.
export FAKE_LOCKDOWN=1 FAKE_INTERNET=1 FAKE_PODS="alice-backend bob-data" PRIVATE_AI_PROXY_READY_SECONDS=0
fails=0
check() { if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1: expected '$3', got '$2'"; fails=$((fails+1)); fi; }
selfcheck() { rm -f "$FAKE_APPLIED" "$FAKE_DELETED"; "$HERE/../selfcheck.sh" "$@" 2>&1 || true; }

cat > "$FAKE_VALUES_JSON" <<'V'
{"stack": "workspaces",
 "workspaces": {"namespace": "pods-ns", "egressProxy": {"namespace": "egress-ns"},
                "previews": {"enabled": true, "namespace": "previews-ns", "tunnelNamespace": "tunnel-ns"}},
 "images": {"egressProxy": "ubuntu/squid:6.6-24.04_edge@sha256:0123456789abcdef"}}
V

out="$(selfcheck)"
for line in "PASS  the egress proxy is running" \
            "PASS  no pod on this machine mounts a Kubernetes service account token" \
            "PASS  a pod cannot reach the internet directly" \
            "PASS  a pod cannot reach the Kubernetes API" \
            "PASS  a pod has no Kubernetes service account token" \
            "PASS  a pod's environment holds no credential but its own" \
            "PASS  an allowed host works through the proxy" \
            "PASS  a host no role allows is refused by the proxy" \
            "PASS  the preview router is not opened on the machine" \
            "PASS  a preview cannot reach a pod" \
            "PASS  a pod cannot reach a preview" \
            "PASS  a preview is refused a host outside its role"; do
  check "healthy machine: $line" "$(grep -c -F "$line" <<<"$out")" "1"
done
check "healthy machine: the summary" "$(grep '^Result' <<<"$out")" "Result: 12 passed, 0 failed, 0 skipped"
check "no chat check is run" "$(grep -c -F "can use\|gateway\|chat app" <<<"$out" || true)" "0"
check "no groups file is needed" "$(grep -c -F "Groups file not found" <<<"$out" || true)" "0"

# What it makes: a test pod built like a developer's pod, and its own identity for the proxy.
applied="$(cat "$FAKE_APPLIED")"
check "the test pods run the proxy's own image" \
  "$(grep -c 'image: ubuntu/squid:6.6-24.04_edge@sha256:0123456789abcdef' <<<"$applied")" "2"
check "the test pods have no Kubernetes token" "$(grep -c 'automountServiceAccountToken: false' <<<"$applied")" "2"
check "the test pods have no capability and cannot gain privileges" \
  "$(grep -cE 'allowPrivilegeEscalation: false|drop: \["ALL"\]|runAsNonRoot: true' <<<"$applied")" "6"
check "the test pod is in the pods namespace of the installed chart" \
  "$(grep -c 'namespace: pods-ns' <<<"$applied")" "2"
# Previews (#236): a test preview, in the previews namespace, with the policy the agent gives a
# preview (DNS and the proxy) and the same identity for the proxy, so the same single allowed host.
check "the test preview is in the previews namespace of the installed chart" \
  "$(grep -c 'namespace: previews-ns' <<<"$applied")" "2"
check "both test pods listen, so a blocked connection is the policy's doing" \
  "$(grep -c 'LocalPort => 8080' <<<"$applied")" "2"
check "its identity goes to the proxy's namespace" "$(grep -c 'namespace: egress-ns' <<<"$applied")" "2"
check "its id can never be a developer's pod id" "$(grep -c 'podded.io/pod: selfcheck.test' <<<"$applied")" "4"
check "the proxy gets a file of its own, never the agent's" \
  "$(grep -cE 'name: egress-proxy-selfcheck|_selfcheck.conf' <<<"$applied")" "3"
check "the role file allows one host and no other" \
  "$(grep -c 'acl selfcheck_host dstdomain -n example.com' <<<"$applied")" "1"
check "their policies only let them reach DNS and the proxy" \
  "$(grep -E '^ +port: ' <<<"$applied" | awk '{print $2}' | paste -sd' ' -)" "53 53 3128 53 53 3128"
token="$(awk '/name: EGRESS_PROXY_TOKEN/ {getline; gsub(/[ "]/, ""); sub(/^value:/, ""); print; exit}' <<<"$applied")"
check "the pod gets a token of this run" "$([[ "$token" =~ ^[0-9a-f]{64}$ ]] && echo yes)" "yes"
check "the proxy never gets the token itself" "$(grep -c -F "selfcheck.test $token" <<<"$applied" || true)" "0"
check "the proxy gets its sha256" "$(grep -cE 'selfcheck.test [0-9a-f]{64}$' <<<"$applied")" "1"

# Nothing of ours is left on the machine: both identity objects and the pod go.
deleted="$(sort -u "$FAKE_DELETED")"
check "everything it made is removed" "$(paste -sd' ' - <<<"$deleted")" \
  "egress-ns configmap egress-proxy-selfcheck egress-ns secret egress-proxy-selfcheck pods-ns networkpolicy selfcheck pods-ns pod selfcheck previews-ns networkpolicy selfcheck previews-ns pod selfcheck"

json="$(FAKE_JSON=1 "$HERE/../selfcheck.sh" --json 2>/dev/null || true)"
check "--json prints one line of JSON only" "$(wc -l <<<"$json" | tr -d ' ')" "1"
check "--json object matches Contract 2" "$(python3 - "$json" "$HERE/../../contract/api/status-request-ok.json" <<'PY'
import json, sys
got, want = json.loads(sys.argv[1]), json.load(open(sys.argv[2]))["selfcheck"]
ok = set(got) == set(want) and all(type(got[k]) is type(want[k]) for k in want)
ok = ok and all(set(c) == {"name", "result"} and c["result"] in ("pass", "fail", "skip") for c in got["checks"])
ok = ok and got["passed"] + got["failed"] + got["skipped"] == len(got["checks"])
print("valid" if ok else "invalid: %s" % got)
PY
)" "valid"
check "--json counts, with the pods namespace's lockdown" \
  "$(python3 -c 'import json,sys; j=json.loads(sys.argv[1]); print(j["passed"],j["failed"],j["skipped"],j["lockdown_enabled"])' "$json")" \
  "12 0 0 True"

# Each check fails when the protection it is about is removed.
loosened() { env "$1" "$HERE/../selfcheck.sh" 2>&1 | grep -c -F "FAIL  $2" || true; }
check "a pod that reaches the internet fails the check" \
  "$(loosened FAKE_POD_INTERNET=1 "a pod cannot reach the internet directly")" "1"
check "a pod that reaches the Kubernetes API fails the check" \
  "$(loosened FAKE_POD_API=1 "a pod cannot reach the Kubernetes API")" "1"
check "a mounted service account token fails the check" \
  "$(loosened FAKE_POD_SATOKEN=1 "a pod has a Kubernetes service account token mounted")" "1"
check "a credential in the environment fails the check, by name" \
  "$(loosened FAKE_POD_ENV=AWS_SECRET_ACCESS_KEY "a pod's environment holds a credential: AWS_SECRET_ACCESS_KEY")" "1"
check "an allowed host that does not work fails the check" \
  "$(loosened FAKE_PROXY_ALLOWED=403 "an allowed host does not work through the proxy (example.com: 403)")" "1"
check "a host no role allows that is let through fails the check" \
  "$(loosened FAKE_PROXY_DENIED=200 "a host no role allows should be refused by the proxy (example.org: 200)")" "1"
check "a proxy that is not ready fails the check" \
  "$(loosened FAKE_PROXY_DOWN=1 "the egress proxy is not ready")" "1"
check "a test pod that does not start fails the check" \
  "$(loosened FAKE_POD_FAILS=1 "the test pod did not start")" "1"
check "a router with a host port fails the check" \
  "$(loosened FAKE_ROUTER_HOSTPORT=1 "the preview router is opened on the machine: host port")" "1"
check "a router Service opened on the machine fails the check" \
  "$(loosened FAKE_ROUTER_NODEPORT=1 "the preview router is opened on the machine: NodePort Service preview-router")" "1"
check "a preview that reaches a pod fails the check" \
  "$(loosened FAKE_PREVIEW_TO_POD=1 "a preview cannot reach a pod: the connection succeeded")" "1"
check "a pod that reaches a preview fails the check" \
  "$(loosened FAKE_POD_TO_PREVIEW=1 "a pod cannot reach a preview: the connection succeeded")" "1"
check "a preview let through to a host outside its role fails the check" \
  "$(loosened FAKE_PREVIEW_DENIED=200 "a preview should be refused a host outside its role (example.org: 200)")" "1"
check "a proxy a preview cannot reach fails the check" \
  "$(loosened FAKE_PREVIEW_DENIED=unreachable "a preview cannot reach the egress proxy")" "1"
out="$(FAKE_PREVIEW_APPLY_FAILS=1 selfcheck)"
check "a full previews quota fails only the test preview" \
  "$(grep -c -F "FAIL  the test preview could not be created" <<<"$out")/$(grep -c '^  FAIL' <<<"$out")" "1/1"
check "a full previews quota still runs the test pod's checks" \
  "$(grep -c -F "PASS  a host no role allows is refused by the proxy" <<<"$out")" "1"
check "a test preview that does not start fails the check" \
  "$(loosened FAKE_PREVIEW_FAILS=1 "the test preview did not start")" "1"
check "a pod of this machine that mounts a Kubernetes token fails the check" \
  "$(loosened FAKE_POD_WITH_TOKEN=alice-backend "a pod on this machine mounts a Kubernetes service account token: alice-backend")" "1"

# A machine with no pod yet, and one whose pods cannot be read.
out="$(FAKE_PODS= selfcheck)"
check "no pod yet: the pods' own tokens are skipped" \
  "$(grep -c -F "SKIP  the pods' own Kubernetes tokens (this machine has no pod yet)" <<<"$out")" "1"

# Without the lockdown or without internet, blocked connections would prove nothing.
out="$(FAKE_LOCKDOWN= selfcheck)"
check "no lockdown: the pod checks are skipped" \
  "$(grep -c -F "SKIP  the lockdown is not enabled" <<<"$out")" "1"
check "no lockdown: no test pod is made" "$(cat "$FAKE_APPLIED" 2>/dev/null | wc -c | tr -d ' ')" "0"
check "no lockdown: lockdown_enabled is false" \
  "$(FAKE_LOCKDOWN= "$HERE/../selfcheck.sh" --json 2>/dev/null | python3 -c 'import json,sys; print(json.load(sys.stdin)["lockdown_enabled"])')" \
  "False"
# Without internet only the two checks that need it are skipped; the others still hold.
out="$(FAKE_INTERNET= selfcheck)"
check "no internet: only the checks that need it are skipped" \
  "$(grep -c -F "(this machine itself has no internet)" <<<"$out")" "2"
check "no internet: the Kubernetes API is still checked" \
  "$(grep -c -F "PASS  a pod cannot reach the Kubernetes API" <<<"$out")" "1"
check "no internet: a host no role allows is still refused" \
  "$(grep -c -F "PASS  a host no role allows is refused by the proxy" <<<"$out")" "1"
check "no internet: the summary" "$(grep '^Result' <<<"$out")" "Result: 10 passed, 0 failed, 2 skipped"

# Credentials the proxy does not know: the refusal check would say nothing, so it is skipped.
out="$(FAKE_PROXY_ALLOWED=407 FAKE_PROXY_DENIED=407 selfcheck)"
check "unknown credentials: the refusal check is skipped, not failed" \
  "$(grep -c -F "SKIP  a host no role allows (the proxy did not take this run's credentials: 407)" <<<"$out")" "1"

# A machine whose chart has previews switched off: none of their checks, and nothing made for them.
out="$(FAKE_NO_PREVIEWS=1 selfcheck)"
check "no previews: their checks are skipped once" \
  "$(grep -c -F "SKIP  previews (not installed on this machine)" <<<"$out")" "1"
check "no previews: no test preview is made" "$(grep -c 'previews-ns' "$FAKE_APPLIED" || true)" "0"
check "no previews: the summary" "$(grep '^Result' <<<"$out")" "Result: 8 passed, 0 failed, 1 skipped"

exit $((fails > 0))
