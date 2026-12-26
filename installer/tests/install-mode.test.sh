#!/usr/bin/env bash
# Checks install.sh --mode: workspace mode installs the chart's workspaces stack with the lockdown on
# and never touches the chat stack (no model, no gateway key, no chat app); the mode is saved so a
# plain re-run keeps it. install.sh is sourced (its main() does not run), the slow steps are stubbed,
# and helm/kubectl are fakes that log every call to $STATE/calls.
# Usage: tests/install-mode.test.sh
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
STATE="$(mktemp -d)"
export STATE
trap 'rm -rf "$STATE"' EXIT
fails=0
check() { if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1: expected '$3', got '$2'"; fails=$((fails+1)); fi; }

ETC="$STATE/etc"
# $1.. = install.sh options. Prints the exit code; the calls are in $STATE/calls, the output in $STATE/out.
run_install() {
  : > "$STATE/calls"
  (
    export PRIVATE_AI_ETC="$ETC" PRIVATE_AI_MEMINFO="$STATE/meminfo"
    # shellcheck source=../install.sh
    source "$HERE/../install.sh" "$@"
    preflight() { :; }; install_k3s() { :; }; use_kubeconfig() { :; }; install_helm() { :; }
    install_age() { echo "install_age" >> "$STATE/calls"; }
    setup_user_kubeconfig() { :; }; start_agent() { echo "start_agent" >> "$STATE/calls"; }
    sleep() { :; }
    helm() { echo "helm $*" >> "$STATE/calls"; }
    wait_rollout() { echo "wait_rollout $1" >> "$STATE/calls"; }
    missing_models() { echo qwen-1.5b; }
    kubectl() { echo "kubectl $*" >> "$STATE/calls"; case "$*" in *"get "*) return 1 ;; esac; }
    export -f kubectl
    HERE="$STATE"; mkdir -p "$HERE/scripts"
    for s in create-secrets setup-keys; do
      printf '#!/bin/sh\necho %s >> "$STATE/calls"\n' "$s" > "$HERE/scripts/$s.sh"
    done
    printf '#!/bin/sh\necho selfcheck >> "$STATE/calls"\n' > "$HERE/selfcheck.sh"
    chmod +x "$HERE"/scripts/*.sh "$HERE/selfcheck.sh"
    main
  ) > "$STATE/out" 2>&1 && echo 0 || echo $?
}
calls() { grep -c -- "$1" "$STATE/calls" || true; }

printf 'MemTotal:       16384000 kB\nMemFree:         1000000 kB\n' > "$STATE/meminfo"
rc="$(run_install --mode workspaces)"
check "workspaces: exits zero"                   "$rc" "0"
check "workspaces: the workspaces stack"         "$(grep 'helm upgrade' "$STATE/calls" | grep -c -- '--set stack=workspaces')" "1"
check "workspaces: the lockdown is never lifted" "$(calls 'lockdown.enabled=false')" "0"
check "workspaces: installed with the lockdown"  "$(calls 'lockdown.enabled=true')" "1"
check "workspaces: no model download"            "$(calls 'ollama')" "0"
check "workspaces: no gateway secrets or keys"   "$(calls 'create-secrets\|setup-keys\|litellm')" "0"
check "workspaces: no chat app"                  "$(calls 'open-webui\|webui-admin')" "0"
check "workspaces: no model disk"                "$(calls 'ollama-models')" "0"
check "workspaces: the base namespace"           "$(calls 'create namespace private-ai')" "1"
check "workspaces: the self-checks are run"      "$(calls '^selfcheck$')" "1"
check "workspaces: the agent is started"         "$(calls 'start_agent')" "1"
check "workspaces: age is installed (machine key)" "$(calls 'install_age')" "1"
check "workspaces: the mode is saved"            "$(cat "$ETC/mode")" "workspaces"
# Previews (#236): their quota is a quarter of the machine's memory (16384000 kB / 4, in MiB).
check "workspaces: previews get a quarter of the memory" \
  "$(grep 'helm upgrade' "$STATE/calls" | grep -c -- '--set workspaces.previews.quota=4000Mi')" "1"
check "workspaces: no chat address is printed"   "$(grep -c 'Chat app' "$STATE/out" || true)" "0"

rc="$(run_install --no-check)"
check "re-run: keeps the saved mode"             "$(grep 'helm upgrade' "$STATE/calls" | grep -c -- '--set stack=workspaces')" "1"

rc="$(run_install --mode chat --no-check)"
check "switching mode is refused"                "$([ "$rc" -ne 0 ] && echo yes)" "yes"
check "the message says how to switch"           "$(grep -c 'uninstall.sh' "$STATE/out")" "1"
check "nothing was installed"                    "$(calls 'helm upgrade')" "0"
check "the saved mode is unchanged"              "$(cat "$ETC/mode")" "workspaces"

rm -f "$ETC/mode"
rc="$(run_install --mode chat --no-check)"
check "chat: exits zero"                         "$rc" "0"
check "chat: the chat stack"                     "$(grep 'helm upgrade' "$STATE/calls" | grep -c -- '--set stack=chat')" "2"
check "chat: models are downloaded"              "$(calls 'ollama pull')" "1"
check "chat: gateway keys are made"              "$(calls 'setup-keys')" "1"
check "chat: the mode is saved"                  "$(cat "$ETC/mode")" "chat"
check "chat: no previews quota"                  "$(calls 'previews.quota')" "0"
check "chat: no age, no machine key"             "$(calls 'install_age')" "0"

rm -f "$ETC/mode"
rc="$(run_install --no-check)"
check "no saved mode: workspaces"                "$(grep 'helm upgrade' "$STATE/calls" | grep -c -- '--set stack=workspaces')" "1"
check "no saved mode: no chat stack"             "$(grep 'helm upgrade' "$STATE/calls" | grep -c -- '--set stack=chat' || true)" "0"

rm -f "$ETC/mode" "$STATE/meminfo"
rc="$(run_install --mode workspaces --no-check)"
check "unreadable memory: the chart's own quota" "$(calls 'previews.quota')" "0"

rc="$(run_install --mode other)"
check "an unknown mode is refused"               "$([ "$rc" -ne 0 ] && echo yes)" "yes"
check "the message names the modes"              "$(grep -c 'chat or workspaces' "$STATE/out")" "1"

exit $((fails > 0))
