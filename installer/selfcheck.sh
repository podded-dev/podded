#!/usr/bin/env bash
# Self-checks for the Podded stack. Prints PASS / FAIL / SKIP for each check
# and exits with status 1 if any check failed.
#
#   ./selfcheck.sh [--json] [--groups FILE]
#
# What is checked follows the mode the chart is installed with.
# Chat mode: everything is running, the chat app answers, each gateway key can
# use its models and is refused the others, document embeddings work, and the
# network lockdown really blocks traffic. The groups come from the groups file
# (default: /etc/private-ai/groups.txt if it exists, else groups.txt next to
# this script) and the models from the values the chart was installed with.
# Workspace mode: the egress proxy is running, no pod on the machine mounts a
# Kubernetes token, and, from a test pod of its own
# (scripts/selfcheck-workspaces.sh), that direct connections and the Kubernetes
# API are blocked, that an allowed host works through the proxy and any other
# host is refused, and that the pod holds no Kubernetes token, and no
# credential but the ones a pod of this machine is given. With previews (#236):
# the preview router is not opened on the machine, and from a test preview,
# that it and the test pod cannot reach each other and that the proxy refuses
# it a host outside its role.
#
# --json prints only the Contract 2 "selfcheck" object (see docs/adr/0002) and
# still exits 1 if any check failed.
set -uo pipefail   # no -e: every check must run

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/lib.sh
source "$HERE/scripts/lib.sh"
use_kubeconfig

ETC_DIR="${PRIVATE_AI_ETC:-/etc/private-ai}"
GROUPS_FILE=""
JSON=0
while [ $# -gt 0 ]; do
  case "$1" in
    --json) JSON=1 ;;
    --groups)
      [ $# -ge 2 ] || die "--groups needs a file name"
      GROUPS_FILE="$2"
      shift
      ;;
    -h|--help) sed -n '2,24p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "Unknown option: $1 (try --help)" ;;
  esac
  shift
done
if [ -z "$GROUPS_FILE" ]; then
  if [ -f "$ETC_DIR/groups.txt" ]; then GROUPS_FILE="$ETC_DIR/groups.txt"; else GROUPS_FILE="$HERE/groups.txt"; fi
fi

for tool in kubectl python3 helm curl; do
  command -v "$tool" >/dev/null 2>&1 || die "$tool not found"
done

# In --json mode stdout carries only the JSON object (fd 3); the human lines are dropped.
exec 3>&1
[ "$JSON" -eq 0 ] || exec 1>/dev/null

RESULTS="$(mktemp)"
PASS=0; FAIL=0; SKIP=0
LOCKDOWN=false
record() { printf '%s\t%s\n' "$1" "$2" >> "$RESULTS"; printf '  %s  %s\n' "$3" "$2"; }
pass() { PASS=$((PASS + 1)); record pass "$*" PASS; }
fail() { FAIL=$((FAIL + 1)); record fail "$*" FAIL; }
skip() { SKIP=$((SKIP + 1)); record skip "$*" SKIP; }

# Contract 2 allows at most 50 checks: when there are more, keep the failures, then the skips.
print_json() {
  python3 - "$RESULTS" "$PASS" "$FAIL" "$SKIP" "$LOCKDOWN" <<'PY'
import json, sys
path, passed, failed, skipped, lockdown = sys.argv[1:]
checks = []
for line in open(path, encoding="utf-8"):
    result, _, name = line.rstrip("\n").partition("\t")
    checks.append({"name": name[:200], "result": result})
order = {"fail": 0, "skip": 1, "pass": 2}
checks = sorted(checks, key=lambda c: order[c["result"]])[:50]
print(json.dumps({
    "passed": int(passed), "failed": int(failed), "skipped": int(skipped),
    "lockdown_enabled": lockdown == "true", "checks": checks,
}))
PY
}

summary() {
  echo
  echo "Result: $PASS passed, $FAIL failed, $SKIP skipped"
  if [ "$JSON" -eq 1 ]; then print_json >&3; fi
  rm -f "$RESULTS"
  [ "$FAIL" -eq 0 ]
}

# The values the chart is installed with (the shipped values plus any override file): what the
# machine really runs, not what this checkout says.
VALUES="$(helm get values "$RELEASE" -n "$NS" -a -o json 2>/dev/null || true)"
[ -n "$VALUES" ] || die "Could not read the installed chart (helm get values $RELEASE -n $NS): is the stack installed?"

# value_of PATH DEFAULT: one text value of the installed values, by dotted path.
value_of() {
  printf '%s' "$VALUES" | python3 -c '
import json, sys
try:
    value = json.load(sys.stdin)
except ValueError:
    value = None
for key in sys.argv[1].split("."):
    value = value.get(key) if isinstance(value, dict) else None
print(value if isinstance(value, str) else sys.argv[2])' "$1" "$2"
}

# Everything the checks made, removed however the script ends. The workspace checks make objects
# in the cluster: they replace this hook with their own.
remove_what_the_checks_made() { :; }
trap 'remove_what_the_checks_made; pf_stop; rm -f "$RESULTS"' EXIT
# An interrupted run cleans up too: the EXIT trap runs when the shell exits.
trap 'exit 130' INT
trap 'exit 143' TERM

# ------------------------------------------------------- workspace mode ----
if [ "$(value_of stack chat)" = workspaces ]; then
  PODS_NS="$(value_of workspaces.namespace "$PODS_NS")"
  EGRESS_NS="$(value_of workspaces.egressProxy.namespace "$EGRESS_NS")"
  PROXY_IMAGE="$(value_of images.egressProxy "")"
  PREVIEWS_NS="$(value_of workspaces.previews.namespace "$PREVIEWS_NS")"
  TUNNEL_NS="$(value_of workspaces.previews.tunnelNamespace "$TUNNEL_NS")"
  # shellcheck source=scripts/selfcheck-workspaces.sh
  source "$HERE/scripts/selfcheck-workspaces.sh"
  workspace_checks
  summary
  exit
fi

# ------------------------------------------------------------ chat mode ----
[ -f "$GROUPS_FILE" ] || die "Groups file not found: $GROUPS_FILE"

# Chat model aliases (one per line) and the embedding alias.
read_models() {
  printf '%s' "$VALUES" | python3 -c '
import json, sys
m = json.load(sys.stdin)["models"]
for c in m["chat"]:
    print("chat", c["alias"])
print("embed", m["embedding"]["alias"])' 2>/dev/null
}
CHAT_MODELS=(); EMBED=""
while read -r kind alias; do
  case "$kind" in chat) CHAT_MODELS+=("$alias") ;; embed) EMBED="$alias" ;; esac
done < <(read_models)
[ "${#CHAT_MODELS[@]}" -gt 0 ] || die "Could not read the models from the installed chart (helm get values $RELEASE -n $NS)"

# The groups file as "alias models" lines. webui is the chat app's own
# key: it is allowed everything, so it is not checked for refusals.
GROUP_LINES="$(sed -e 's/#.*//' "$GROUPS_FILE" | awk 'NF >= 2 && $1 != "webui" {print $1, $2}')"

# ------------------------------------------------------------ 1. running ----
echo "Services"
for d in ollama litellm-db litellm open-webui; do
  if kubectl -n "$NS" rollout status "deploy/$d" --timeout=10s >/dev/null 2>&1; then
    pass "$d is running"
  else
    fail "$d is not ready (kubectl -n $NS describe pod -l app=$d)"
  fi
done

code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 15 http://127.0.0.1:30080 2>/dev/null || true)"
if [ "$code" = "200" ]; then
  pass "the chat app answers on port 30080"
else
  fail "the chat app does not answer on port 30080 (HTTP ${code:-none})"
fi

# ------------------------------------------------------------ 2. gateway ----
echo
echo "Gateway and model access"
if ! pf_start; then
  fail "the gateway is not reachable"
  summary
  exit 1
fi
pass "the gateway answers"

key_of() {
  kubectl -n "$NS" get secret "key-$1" -o jsonpath='{.data.api-key}' 2>/dev/null | base64 -d
}

# api KEY PATH JSON -> prints the response body, then the HTTP status on the last line
api() {
  curl -s --max-time 300 -w '\n%{http_code}' -X POST "$LITELLM_URL$2" \
    -H "Authorization: Bearer $1" -H 'Content-Type: application/json' -d "$3" 2>/dev/null
}
last_line() { printf '%s' "$1" | tail -n 1; }

# expect_allowed GROUP MODEL
expect_allowed() {
  local key out code
  key="$(key_of "$1")"
  if [ -z "$key" ]; then skip "no key for '$1' (is it in groups.txt?)"; return; fi
  out="$(api "$key" /v1/chat/completions \
    "{\"model\":\"$2\",\"max_tokens\":8,\"messages\":[{\"role\":\"user\",\"content\":\"Say hi\"}]}")"
  code="$(last_line "$out")"
  if [ "$code" = "200" ]; then
    pass "'$1' can use $2"
  else
    fail "'$1' should be able to use $2 (HTTP ${code:-none})"
  fi
}

# expect_denied GROUP MODEL
expect_denied() {
  local key out code
  key="$(key_of "$1")"
  if [ -z "$key" ]; then skip "no key for '$1' (is it in groups.txt?)"; return; fi
  out="$(api "$key" /v1/chat/completions \
    "{\"model\":\"$2\",\"max_tokens\":8,\"messages\":[{\"role\":\"user\",\"content\":\"Say hi\"}]}")"
  code="$(last_line "$out")"
  case "$code" in
    4*) pass "'$1' is refused $2 (HTTP $code)" ;;
    *)  fail "'$1' should be refused $2 (HTTP ${code:-none})" ;;
  esac
}

# Per group: the models it may use first, then the ones it must be refused.
EMBED_GROUP=""
while read -r group models; do
  [ -n "$group" ] || continue
  for m in "${CHAT_MODELS[@]}"; do
    case ",$models," in *",$m,"*) expect_allowed "$group" "$m" ;; esac
  done
  for m in "${CHAT_MODELS[@]}"; do
    case ",$models," in *",$m,"*) ;; *) expect_denied "$group" "$m" ;; esac
  done
  case ",$models," in *",$EMBED,"*) [ -n "$EMBED_GROUP" ] || EMBED_GROUP="$group" ;; esac
done <<<"$GROUP_LINES"

key=""
[ -z "$EMBED_GROUP" ] || key="$(key_of "$EMBED_GROUP")"
if [ -n "$key" ]; then
  out="$(api "$key" /v1/embeddings "{\"model\":\"$EMBED\",\"input\":\"hello\"}")"
  code="$(last_line "$out")"
  if [ "$code" = "200" ] && printf '%s' "$out" | grep -q '"embedding"'; then
    pass "document embeddings work"
  else
    fail "document embeddings failed (HTTP ${code:-none})"
  fi
elif [ -n "$EMBED_GROUP" ]; then
  skip "embeddings (no key for '$EMBED_GROUP')"
else
  skip "embeddings (no group may use '$EMBED')"
fi

# ----------------------------------------------------------- 3. lockdown ----
echo
echo "Network lockdown"

# can_run TOOL DEPLOYMENT: is the tool available inside the container?
can_run() {
  case "$1" in
    python) kubectl -n "$NS" exec "deploy/$2" -- python -c 'pass' >/dev/null 2>&1 ;;
    bash)   kubectl -n "$NS" exec "deploy/$2" -- bash -c 'true' >/dev/null 2>&1 ;;
  esac
}

# connect TOOL DEPLOYMENT HOST PORT: succeeds if a TCP connection can be opened
connect() {
  case "$1" in
    python)
      kubectl -n "$NS" exec "deploy/$2" -- python -c \
        'import socket,sys; socket.create_connection((sys.argv[1], int(sys.argv[2])), timeout=5)' \
        "$3" "$4" >/dev/null 2>&1
      ;;
    bash)
      kubectl -n "$NS" exec "deploy/$2" -- bash -c \
        'timeout 5 bash -c "exec 3<>/dev/tcp/$0/$1"' "$3" "$4" >/dev/null 2>&1
      ;;
  esac
}

# expect_blocked LABEL TOOL DEPLOYMENT HOST PORT
expect_blocked() {
  if ! can_run "$2" "$3"; then skip "$1 (no $2 in the container)"; return; fi
  if connect "$2" "$3" "$4" "$5"; then
    fail "$1: the connection succeeded, it should be blocked"
  else
    pass "$1 is blocked"
  fi
}

if kubectl -n "$NS" get networkpolicy default-deny-egress >/dev/null 2>&1; then
  LOCKDOWN=true
fi
if [ "$LOCKDOWN" != true ]; then
  skip "the lockdown is not enabled (installed with --no-lockdown?)"
elif ! machine_has_internet; then
  skip "this machine itself has no internet, so blocked connections prove nothing"
else
  # Positive control: proves the test method works and the allowed path is open
  if can_run python open-webui; then
    if connect python open-webui litellm 4000; then
      pass "chat app -> gateway is allowed (control)"
    else
      fail "chat app -> gateway is blocked: the chat app cannot work"
    fi
  else
    skip "chat app -> gateway control (no python in the container)"
  fi
  expect_blocked "chat app -> internet"         python open-webui  1.1.1.1 443
  expect_blocked "chat app -> model server"     python open-webui  ollama 11434
  expect_blocked "gateway -> internet"          python litellm     1.1.1.1 443
  expect_blocked "model server -> internet"     bash   ollama      1.1.1.1 443
  expect_blocked "gateway database -> internet" bash   litellm-db  1.1.1.1 443
fi

summary
