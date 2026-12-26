#!/usr/bin/env bash
# Workspace mode self-checks (#156), sourced by selfcheck.sh. Not meant to be run on its own: it
# uses that script's pass/fail/skip.
#
# The checks run from a test pod of this script's own making, in the pods namespace, built like a
# developer's pod (agent/pods.py) in the ways these checks are about: no Kubernetes token, no
# capability, and the egress proxy as its only way out. From there it checks that direct connections are blocked, that the proxy lets
# through an allowed host and refuses any other, and that the pod holds nothing it should not.
#
# Previews (#236): when the chart has them, the preview router must not be opened on the machine, and
# a test preview of this script's making, in the previews namespace with the policy the agent gives
# a preview, must not reach the test pod, nor the test pod it, and the proxy must refuse it a host
# outside its role. Both test pods listen on a port, so a connection that fails is the policies' doing.
#
# The test pod gets its own identity for the proxy: one Squid file and the hash of a token made for
# this run, in a ConfigMap and a Secret named egress-proxy-selfcheck. The proxy reads them next to
# the agent's own (chart/templates/egress-proxy.yaml), and neither writer can touch the other's.
# Both are removed when the run ends, so the machine keeps no credential of ours. Those names are
# fixed, so a run started while another is going takes over its identity: run one at a time.

# A developer's pod id can never hold a dot (POD_ID_PATTERN in the agent, pinned by the shared
# fixture contract/workspace/invalid/pod-id-with-dot.json), so this one is ours alone.
CHECK_POD_ID="selfcheck.test"
CHECK_NAME="selfcheck"         # the name of the Kubernetes objects of this check
CHECK_IDENTITY="egress-proxy-selfcheck"   # its ConfigMap and Secret, read by the proxy
# IANA's example domains: they exist, they are nobody's service, and a connection to one carries
# nothing. The pod may reach the first through the proxy; the second is what no role allows.
ALLOWED_HOST="example.com"
DENIED_HOST="example.org"
# How long to wait for the proxy to read the role file of this run: it reaches the proxy within
# about a minute (the mount syncs, then Squid reloads). $PRIVATE_AI_PROXY_READY_SECONDS for a
# machine that is slower, or for a test.
PROXY_READY_SECONDS="${PRIVATE_AI_PROXY_READY_SECONDS:-180}"
CREATED=0
PREVIEWS=0
# Both test pods listen on this port until the run ends (at most 30 minutes, like `sleep 1800`). The
# image has perl: the listener needs nothing else.
CHECK_PORT=8080
CHECK_LISTEN="alarm 1800; my \$s = IO::Socket::INET->new(LocalPort => $CHECK_PORT, Listen => 5, ReuseAddr => 1) or die; while (1) { my \$c = \$s->accept; close \$c if \$c }"

# The hook selfcheck.sh's EXIT trap calls. A run killed outright (SIGKILL, a reboot) leaves the
# identity behind; the next run removes it before making its own.
remove_what_the_checks_made() { remove_check_objects; }

remove_check_objects() {
  [ "$CREATED" -eq 1 ] || return 0
  kubectl -n "$PODS_NS" delete pod "$CHECK_NAME" --ignore-not-found --now >/dev/null 2>&1
  kubectl -n "$PODS_NS" delete networkpolicy "$CHECK_NAME" --ignore-not-found >/dev/null 2>&1
  kubectl -n "$EGRESS_NS" delete configmap "$CHECK_IDENTITY" --ignore-not-found >/dev/null 2>&1
  kubectl -n "$EGRESS_NS" delete secret "$CHECK_IDENTITY" --ignore-not-found >/dev/null 2>&1
  if [ "$PREVIEWS" -eq 1 ]; then
    kubectl -n "$PREVIEWS_NS" delete pod "$CHECK_NAME" --ignore-not-found --now >/dev/null 2>&1
    kubectl -n "$PREVIEWS_NS" delete networkpolicy "$CHECK_NAME" --ignore-not-found >/dev/null 2>&1
  fi
}

# The test pod's identity for the proxy, then the test pod. The test preview is made by preview_checks.
create_check_objects() {
  CREATED=1
  remove_check_objects   # a run that was interrupted leaves nothing in the way
  kubectl apply -f - >/dev/null 2>&1 <<YAML || return 1
apiVersion: v1
kind: ConfigMap
metadata:
  name: $CHECK_IDENTITY
  namespace: $EGRESS_NS
data:
  _selfcheck.conf: |
    # The self-check's test pod (installer/selfcheck.sh), removed when the check ends.
    acl selfcheck_pod proxy_auth $CHECK_POD_ID
    acl selfcheck_host dstdomain -n $ALLOWED_HOST
    http_access allow selfcheck_pod selfcheck_host
---
apiVersion: v1
kind: Secret
metadata:
  name: $CHECK_IDENTITY
  namespace: $EGRESS_NS
stringData:
  tokens: |
    $CHECK_POD_ID $TOKEN_HASH
YAML
  check_pod_yaml "$PODS_NS" "" | kubectl apply -f - >/dev/null 2>&1
}

# check_pod_yaml NAMESPACE EXTRA_SPEC_LINE: a test pod and the policy that lets it reach the proxy and
# nothing else (the same rules the agent writes for a real pod or preview, on top of the namespace's
# default deny).
check_pod_yaml() {
  local url="http://$CHECK_POD_ID:$TOKEN@egress-proxy.$EGRESS_NS.svc.cluster.local:3128"
  cat <<YAML
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: $CHECK_NAME
  namespace: $1
spec:
  podSelector:
    matchLabels:
      podded.io/pod: $CHECK_POD_ID
  policyTypes: ["Egress"]
  egress:
    - to:
        - namespaceSelector:
            matchLabels:
              kubernetes.io/metadata.name: kube-system
          podSelector:
            matchLabels:
              k8s-app: kube-dns
      ports:
        - protocol: UDP
          port: 53
        - protocol: TCP
          port: 53
    - to:
        - namespaceSelector:
            matchLabels:
              kubernetes.io/metadata.name: $EGRESS_NS
          podSelector:
            matchLabels:
              app: egress-proxy
      ports:
        - protocol: TCP
          port: 3128
---
apiVersion: v1
kind: Pod
metadata:
  name: $CHECK_NAME
  namespace: $1
  labels:
    podded.io/pod: $CHECK_POD_ID
spec:
  $2
  # The proxy's own image: it is already on the machine, so this needs no download, and it has the
  # shell the checks below use. The pod only listens until they are done.
  automountServiceAccountToken: false
  enableServiceLinks: false
  restartPolicy: Never
  terminationGracePeriodSeconds: 1
  securityContext:
    runAsNonRoot: true
    runAsUser: 1001
    runAsGroup: 1001
    seccompProfile:
      type: RuntimeDefault
  containers:
    - name: check
      image: $PROXY_IMAGE
      command: ["perl", "-MIO::Socket::INET", "-e", "$CHECK_LISTEN"]
      # What a pod gets from the agent (egress_proxy_env), with the token itself here rather than
      # from a Secret: this pod lives for one run.
      env:
        - name: EGRESS_PROXY_TOKEN
          value: "$TOKEN"
        - name: HTTPS_PROXY
          value: "$url"
        - name: HTTP_PROXY
          value: "$url"
        - name: https_proxy
          value: "$url"
        - name: http_proxy
          value: "$url"
        - name: NO_PROXY
          value: "localhost,127.0.0.1"
        - name: no_proxy
          value: "localhost,127.0.0.1"
      securityContext:
        allowPrivilegeEscalation: false
        readOnlyRootFilesystem: true
        capabilities:
          drop: ["ALL"]
      resources:
        requests:
          cpu: 10m
          memory: 32Mi
        limits:
          memory: 128Mi
YAML
}

# in_pod PROBE [ARG...]: runs one probe in the test pod and prints what it answered (nothing when
# the pod could not be asked). The probe only ever looks at what the pod itself can see.
in_pod() { in_test_pod "$PODS_NS" "$@"; }
# in_preview PROBE [ARG...]: the same, in the test preview.
in_preview() { in_test_pod "$PREVIEWS_NS" "$@"; }

in_test_pod() {
  local namespace="$1"
  shift
  kubectl -n "$namespace" exec -i "$CHECK_NAME" -- timeout 20 bash -s -- "$@" 2>/dev/null <<'PROBE'
set -u
case "$1" in
  # tcp HOST PORT: can a connection be opened straight to it?
  tcp)
    if timeout 5 bash -c "exec 3<>/dev/tcp/$2/$3" 2>/dev/null; then echo open; else echo blocked; fi
    ;;
  # connect HOST: what the proxy answers to CONNECT HOST:443, with this pod's own credentials
  # (200 allowed, 403 refused, 407 not known). The pod reads them where any program would: its
  # proxy variables.
  connect)
    url=${HTTPS_PROXY#http://}
    credentials=${url%@*}
    address=${url##*@}
    exec 3<>"/dev/tcp/${address%:*}/${address##*:}" 2>/dev/null || { echo unreachable; exit 0; }
    printf 'CONNECT %s:443 HTTP/1.1\r\nHost: %s:443\r\nProxy-Authorization: Basic %s\r\n\r\n' \
      "$2" "$2" "$(printf '%s' "$credentials" | base64 | tr -d '\n')" >&3
    read -r _ code _ <&3 || code=""
    echo "${code:-none}"
    ;;
  # service-account-token: is a Kubernetes service account token mounted?
  service-account-token)
    if [ -e /var/run/secrets/kubernetes.io/serviceaccount/token ]; then echo mounted; else echo none; fi
    ;;
  # env: the names of the variables that look like a credential, other than the ones a pod of this
  # machine is given: its proxy token (#148) and its git relay token (#150). The value is never
  # printed.
  env)
    env | while IFS= read -r line; do
      name=${line%%=*}
      case "$name" in
        EGRESS_PROXY_TOKEN|GIT_RELAY_TOKEN|HTTP_PROXY|HTTPS_PROXY|http_proxy|https_proxy) continue ;;
      esac
      case "$name" in
        *[Kk][Ee][Yy]*|*[Tt][Oo][Kk][Ee][Nn]*|*[Ss][Ee][Cc][Rr][Ee][Tt]*|*[Pp][Aa][Ss][Ss][Ww][Oo][Rr][Dd]*)
          echo "$name"; continue ;;
      esac
      case "${line#*=}" in agk_*|enr_*|sk-*) echo "$name" ;; esac
    done
    ;;
esac
PROBE
}

# expect_blocked_from_pod LABEL HOST PORT: the test pod must not be able to open the connection.
expect_blocked_from_pod() { expect_blocked in_pod "$@"; }
# expect_blocked_from_preview LABEL HOST PORT: nor the test preview.
expect_blocked_from_preview() { expect_blocked in_preview "$@"; }

expect_blocked() {
  case "$("$1" tcp "$3" "$4")" in
    blocked) pass "$2" ;;
    open)    fail "$2: the connection succeeded, it should be blocked" ;;
    *)       fail "$2: the test pod could not be asked" ;;
  esac
}

# What the proxy answers for the allowed host, waiting (up to PROXY_READY_SECONDS) for the role file
# of this run to reach it: the mount syncs, then Squid reloads.
allowed_host_answer() {
  local code deadline
  deadline=$(( $(date +%s) + PROXY_READY_SECONDS ))
  while :; do
    code="$(in_pod connect "$ALLOWED_HOST")"
    [ "$code" != 200 ] || break
    [ "$(date +%s)" -lt "$deadline" ] || break
    sleep 5
  done
  printf '%s' "$code"
}

# The agent's pods whose spec would mount a Kubernetes token (pods.py sets automountServiceAccountToken
# to false). Nothing on a healthy machine; a skip when the machine has no pod yet.
pods_with_token() {
  local pods
  pods="$(kubectl -n "$PODS_NS" get pods -l app.kubernetes.io/managed-by=podded-agent -o json 2>/dev/null \
    | python3 -c '
import json, sys
try:
    items = json.load(sys.stdin)["items"]
except (ValueError, KeyError, TypeError):
    sys.exit(1)
print(len(items), *(p["metadata"]["name"] for p in items
                    if p["spec"].get("automountServiceAccountToken") is not False))' 2>/dev/null)"
  case "$pods" in
    "")  skip "the pods' own Kubernetes tokens (the pods could not be read)" ;;
    "0") skip "the pods' own Kubernetes tokens (this machine has no pod yet)" ;;
    *[0-9]) pass "no pod on this machine mounts a Kubernetes service account token" ;;
    *) fail "a pod on this machine mounts a Kubernetes service account token: ${pods#* }" ;;
  esac
}

# Previews (#236): is the previews namespace there (the chart can switch previews off), and is the
# router, which reviewers' requests reach through the tunnel only, kept off the machine's ports?
router_checks() {
  local found
  if ! kubectl get namespace "$PREVIEWS_NS" >/dev/null 2>&1; then
    skip "previews (not installed on this machine)"
    return
  fi
  PREVIEWS=1
  found="$(kubectl -n "$TUNNEL_NS" get deployment,service -o json 2>/dev/null | python3 -c '
import json, sys
try:
    items = json.load(sys.stdin)["items"]
except (ValueError, KeyError, TypeError):
    sys.exit(1)
if not any(i["kind"] == "Deployment" and i["metadata"]["name"] == "preview-router" for i in items):
    print("missing")
    sys.exit()
opened = []
for item in items:
    name = item["metadata"]["name"]
    if item["kind"] == "Service":
        if item["spec"].get("type", "ClusterIP") != "ClusterIP":
            opened.append("%s Service %s" % (item["spec"]["type"], name))
        continue
    pod = item["spec"]["template"]["spec"]
    if pod.get("hostNetwork"):
        opened.append("host network (%s)" % name)
    if any(port.get("hostPort") for c in pod.get("containers", []) for port in c.get("ports", [])):
        opened.append("host port (%s)" % name)
print("; ".join(opened) or "ok")' 2>/dev/null)"
  case "$found" in
    ok)      pass "the preview router is not opened on the machine (no host port, ClusterIP only)" ;;
    missing) fail "the preview router is not installed (kubectl -n $TUNNEL_NS get deployment preview-router)" ;;
    "")      fail "the preview router could not be read (kubectl -n $TUNNEL_NS get deployment,service)" ;;
    *)       fail "the preview router is opened on the machine: $found" ;;
  esac
}

# From the test preview: it reaches neither the test pod nor the test pod it, and the proxy refuses
# it a host outside its role (the same identity as the test pod's, so the same single allowed host).
preview_checks() {
  local pod_ip preview_ip code
  echo
  echo "From a test preview"
  # Below the pods, as the agent makes a preview, and inside the previews' quota: when previews
  # fill it, this one is refused, which says nothing about the checks of the test pod.
  if ! check_pod_yaml "$PREVIEWS_NS" "priorityClassName: podded-preview" | kubectl apply -f - >/dev/null 2>&1; then
    fail "the test preview could not be created (kubectl -n $PREVIEWS_NS describe resourcequota previews: is it full?)"
    return
  fi
  if ! kubectl -n "$PREVIEWS_NS" wait --for=condition=Ready "pod/$CHECK_NAME" --timeout=180s >/dev/null 2>&1; then
    fail "the test preview did not start (kubectl -n $PREVIEWS_NS describe pod $CHECK_NAME)"
    return
  fi
  pod_ip="$(kubectl -n "$PODS_NS" get pod "$CHECK_NAME" -o jsonpath='{.status.podIP}' 2>/dev/null || true)"
  preview_ip="$(kubectl -n "$PREVIEWS_NS" get pod "$CHECK_NAME" -o jsonpath='{.status.podIP}' 2>/dev/null || true)"
  if [ -z "$pod_ip" ] || [ -z "$preview_ip" ]; then
    fail "the test pods' addresses could not be read (kubectl get pod $CHECK_NAME)"
    return
  fi
  expect_blocked_from_preview "a preview cannot reach a pod" "$pod_ip" "$CHECK_PORT"
  expect_blocked_from_pod "a pod cannot reach a preview" "$preview_ip" "$CHECK_PORT"

  code="$(in_preview connect "$DENIED_HOST")"
  case "$code" in
    403) pass "a preview is refused a host outside its role" ;;
    407) skip "a host outside a preview's role (the proxy did not take this run's credentials: 407)" ;;
    unreachable|none|"")
      fail "a preview cannot reach the egress proxy (${code:-no answer}): previews could not reach their hosts" ;;
    *)   fail "a preview should be refused a host outside its role ($DENIED_HOST: $code)" ;;
  esac
}

workspace_checks() {
  echo "Egress proxy"
  if kubectl -n "$EGRESS_NS" rollout status deploy/egress-proxy --timeout=10s >/dev/null 2>&1; then
    pass "the egress proxy is running"
  else
    fail "the egress proxy is not ready (kubectl -n $EGRESS_NS describe pod -l app=egress-proxy)"
  fi
  if kubectl -n "$PODS_NS" get networkpolicy default-deny-egress >/dev/null 2>&1; then
    LOCKDOWN=true
  fi

  # The pods the agent made, if any: the test pod stands in for them, so what the checks ask of it
  # must be true of them too. Read from the cluster; nobody's pod is ever entered.
  echo
  echo "The pods on this machine"
  pods_with_token

  echo
  echo "Previews"
  router_checks

  echo
  echo "From a test pod"
  if [ "$LOCKDOWN" != true ]; then
    skip "the lockdown is not enabled (installed with --no-lockdown?)"
    return
  fi
  if [ -z "$PROXY_IMAGE" ]; then
    skip "the test pod (no image in the installed chart's values)"
    return
  fi

  TOKEN="$(python3 -c 'import secrets; print(secrets.token_hex(32))')"
  TOKEN_HASH="$(python3 -c 'import hashlib, sys; print(hashlib.sha256(sys.argv[1].encode()).hexdigest())' "$TOKEN")"
  if ! create_check_objects; then
    fail "the test pod could not be created (kubectl -n $PODS_NS apply)"
    return
  fi
  if ! kubectl -n "$PODS_NS" wait --for=condition=Ready "pod/$CHECK_NAME" --timeout=180s >/dev/null 2>&1; then
    fail "the test pod did not start (kubectl -n $PODS_NS describe pod $CHECK_NAME)"
    return
  fi

  pod_checks
  [ "$PREVIEWS" -ne 1 ] || preview_checks
}

# From the test pod: what a developer's pod can reach and what it holds.
pod_checks() {
  local api found code
  # By address: a name lookup the pod is allowed would hide a reachable API behind a DNS failure.
  api="$(kubectl -n default get svc kubernetes -o jsonpath='{.spec.clusterIP}' 2>/dev/null || true)"
  expect_blocked_from_pod "a pod cannot reach the Kubernetes API" "${api:-kubernetes.default.svc}" 443

  case "$(in_pod service-account-token)" in
    none)    pass "a pod has no Kubernetes service account token" ;;
    mounted) fail "a pod has a Kubernetes service account token mounted" ;;
    *)       fail "could not look for a service account token in the test pod" ;;
  esac

  found="$(in_pod env | tr '\n' ' ')"
  if [ -z "${found// /}" ]; then
    pass "a pod's environment holds no credential but its own"
  else
    fail "a pod's environment holds a credential: ${found% }"
  fi

  # Only this one needs the internet itself: a connection that fails on a machine with none would
  # prove nothing. The checks above and the refused host below hold either way.
  if machine_has_internet; then
    expect_blocked_from_pod "a pod cannot reach the internet directly" 1.1.1.1 443
  else
    skip "a pod cannot reach the internet directly (this machine itself has no internet)"
  fi

  code="$(allowed_host_answer)"
  if [ "$code" = 200 ]; then
    pass "an allowed host works through the proxy"
  elif ! machine_has_internet; then
    skip "an allowed host through the proxy (this machine itself has no internet)"
  else
    fail "an allowed host does not work through the proxy ($ALLOWED_HOST: ${code:-no answer})"
  fi

  # Worth asking only once the proxy knows this run's pod: while it does not, every host is refused
  # for the wrong reason (407), which would say nothing about the allowlist. Any other answer means
  # it does (503, for one, is the proxy failing to reach the host, not refusing it).
  case "$code" in
    407|none|unreachable|"")
      skip "a host no role allows (the proxy did not take this run's credentials: ${code:-no answer})"
      return ;;
  esac
  code="$(in_pod connect "$DENIED_HOST")"
  if [ "$code" = 403 ]; then
    pass "a host no role allows is refused by the proxy"
  else
    fail "a host no role allows should be refused by the proxy ($DENIED_HOST: ${code:-no answer})"
  fi
}
