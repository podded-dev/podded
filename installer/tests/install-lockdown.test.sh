#!/usr/bin/env bash
# Forces a model download to fail and checks install.sh puts the lockdown back.
# install.sh is sourced (its main() does not run), the slow steps are stubbed, and
# helm/kubectl are fakes that log every call to $FAKE_STATE/calls.
# Usage: tests/install-lockdown.test.sh
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
FAKE_STATE="$(mktemp -d)"
export FAKE_STATE
trap 'rm -rf "$FAKE_STATE"' EXIT
fails=0
check() { if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1: expected '$3', got '$2'"; fails=$((fails+1)); fi; }

# $1 = pull outcome (fail|ok), $2.. = extra install.sh options. Prints the exit code.
run_install() {
  local pull="$1"; shift
  : > "$FAKE_STATE/calls"
  (
    export PULL="$pull"
    # shellcheck source=../install.sh
    source "$HERE/../install.sh" --mode chat "$@"
    preflight() { :; }; install_k3s() { :; }; use_kubeconfig() { :; }; install_helm() { :; }
    ensure_namespace_and_volume() { :; }; setup_user_kubeconfig() { :; }
    sleep() { :; }
    helm() { echo "helm $*" >> "$FAKE_STATE/calls"; }
    wait_rollout() { :; }
    missing_models() { echo qwen-1.5b; }
    kubectl() {
      case "$*" in
        *"ollama pull"*) [ "$PULL" = ok ] ;;
        *"get secret key-webui"*) return 1 ;;
      esac
    }
    export -f kubectl
    HERE="$FAKE_STATE"; mkdir -p "$HERE/scripts"
    printf '#!/bin/sh\n' | tee "$HERE/scripts/create-secrets.sh" "$HERE/scripts/setup-keys.sh" >/dev/null
    chmod +x "$HERE"/scripts/*.sh
    main
  ) > "$FAKE_STATE/out" 2>&1 && echo 0 || echo $?
}
lockdown_calls() { grep -o 'lockdown.enabled=[a-z]*' "$FAKE_STATE/calls"; }
last_lockdown() { lockdown_calls | tail -1; }

rc="$(run_install fail --no-check)"
check "failed download exits non-zero"           "$([ "$rc" -ne 0 ] && echo yes)" "yes"
check "lockdown is on after a failed download"   "$(last_lockdown)" "lockdown.enabled=true"
check "the message names the failed model"       "$(grep -c "Could not download model 'qwen-1.5b'" "$FAKE_STATE/out")" "1"
check "lockdown was lifted first"                "$(lockdown_calls | head -1)" "lockdown.enabled=false"

rc="$(run_install ok --no-check)"
check "a good run exits zero"                    "$rc" "0"
check "a good run ends with the lockdown on"     "$(last_lockdown)" "lockdown.enabled=true"
check "a good run applies the lockdown once"     "$(grep -c 'lockdown.enabled=true' "$FAKE_STATE/calls")" "1"

rc="$(run_install fail --no-check --no-lockdown)"
check "--no-lockdown stays off after a failure"  "$(last_lockdown)" "lockdown.enabled=false"

exit $((fails > 0))
