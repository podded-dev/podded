#!/usr/bin/env bash
# Checks the chat app login: the chart turns it on by default (and closes signup),
# and install.sh creates the first administrator without a password in kubectl's arguments.
# install.sh is sourced (its main() does not run) and kubectl is a function that logs calls.
# Usage: tests/install-webui-auth.test.sh
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
STATE="$(mktemp -d)"
trap 'rm -rf "$STATE"' EXIT
fails=0
check() { if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1: expected '$3', got '$2'"; fails=$((fails+1)); fi; }

# --- the chart ---
check "values.yaml: login on by default" "$(grep -E '^  auth:' "$HERE/../chart/values.yaml" | tr -d ' ')" "auth:true"
check "values.yaml: no 'test only' left" "$(grep -ci 'test only' "$HERE/../chart/values.yaml" || true)" "0"
if command -v helm >/dev/null; then
  rendered="$(helm template t "$HERE/../chart")"
  check "chart renders WEBUI_AUTH True"  "$(grep -A1 'name: WEBUI_AUTH' <<<"$rendered" | grep -c '"True"')" "1"
  check "chart closes signup"            "$(grep -A1 'name: ENABLE_SIGNUP' <<<"$rendered" | grep -c '"False"')" "1"
  check "chart reads admin from secret"  "$(grep -c 'name: webui-admin' <<<"$rendered")" "2"
  off="$(helm template t "$HERE/../chart" --set openWebui.auth=false)"
  check "auth=false renders WEBUI_AUTH False" "$(grep -A1 'name: WEBUI_AUTH' <<<"$off" | grep -c '"False"')" "1"
  check "auth=false has no admin env"    "$(grep -c 'WEBUI_ADMIN' <<<"$off")" "0"
else
  echo "skip chart rendering (helm not installed)"
fi

# --- the installer ---
# $1 = secret exists|missing, $2 = release exists|missing, $3 = deployed WEBUI_AUTH (True|False). Prints kubectl calls; password in $STATE/pw.
run_admin() {
  : > "$STATE/calls"; : > "$STATE/stdin"
  (
    export PRIVATE_AI_ETC="$STATE/etc"
    S="$1"; R="$2"; A="${3:-}"
    set --
    # shellcheck source=../install.sh
    source "$HERE/../install.sh"
    kubectl() {
      echo "kubectl $*" >> "$STATE/calls"
      case "$*" in
        *"get secret webui-admin"*) [ "$S" = exists ] ;;
        *"get deploy open-webui"*) printf '%s' "$A" ;;
        *"create secret"*) cat >> "$STATE/stdin" ;;
      esac
    }
    helm() { [ "$R" = exists ]; }
    ensure_webui_admin
    echo "$WEBUI_AUTH_ARG|$NEW_ADMIN_PASSWORD" > "$STATE/result"
  ) >/dev/null 2>&1 || true
}

run_admin missing missing
pw="$(cut -d'|' -f2 "$STATE/result")"
check "fresh install: password generated"       "$([ ${#pw} -ge 20 ] && echo yes || echo no)" "yes"
check "fresh install: secret created"           "$(grep -c 'create secret generic webui-admin' "$STATE/calls")" "1"
check "fresh install: password read from stdin" "$(cat "$STATE/stdin")" "$pw"
check "fresh install: password not in arguments" "$(grep -c -F "$pw" "$STATE/calls" || true)" "0"
check "fresh install: login stays on"           "$(cut -d'|' -f1 "$STATE/result")" ""

run_admin exists exists
check "re-run: no new secret"                   "$(grep -c 'create secret' "$STATE/calls" || true)" "0"
check "re-run: nothing to show"                 "$(cat "$STATE/result")" "|"

run_admin missing exists False
check "login-off machine: no secret created"    "$(grep -c 'create secret' "$STATE/calls" || true)" "0"
check "login-off machine: login stays off"      "$(cut -d'|' -f1 "$STATE/result")" "--set openWebui.auth=false"

run_admin missing exists True
check "secret deleted, login on: login stays on"  "$(cut -d'|' -f1 "$STATE/result")" ""
check "secret deleted, login on: secret recreated" "$(grep -c 'create secret generic webui-admin' "$STATE/calls")" "1"

exit $((fails > 0))
