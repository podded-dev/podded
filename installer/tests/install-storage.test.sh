#!/usr/bin/env bash
# Checks that install.sh creates the model disk on first install (with OLLAMA_STORAGE)
# and never touches it on a re-run, whatever OLLAMA_STORAGE says.
# install.sh is sourced (its main() does not run) and kubectl is a function that logs calls.
# Usage: tests/install-storage.test.sh
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
STATE="$(mktemp -d)"
trap 'rm -rf "$STATE"' EXIT
fails=0
check() { if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1: expected '$3', got '$2'"; fails=$((fails+1)); fi; }

# $1 = exists|missing (the disk), $2 = OLLAMA_STORAGE. Prints the applied manifests; exit code in $STATE/rc.
run_install_volume() {
  : > "$STATE/applied"
  (
    export PRIVATE_AI_ETC="$STATE/etc" OLLAMA_STORAGE="$2"
    mkdir -p "$PRIVATE_AI_ETC"
    DISK="$1"
    set --   # install.sh would parse our arguments as options
    # shellcheck source=../install.sh
    source "$HERE/../install.sh"
    kubectl() {
      case "$*" in
        *"get namespace"*) return 0 ;;
        *"get pvc"*) [ "$DISK" = exists ] ;;
        "apply -f -") cat >> "$STATE/applied" ;;
      esac
    }
    ensure_namespace_and_volume
  ) >/dev/null 2>&1
  echo $? > "$STATE/rc"
  cat "$STATE/applied"
}

out="$(run_install_volume missing 5Gi)"
check "first install honours OLLAMA_STORAGE" "$(grep -c 'storage: 5Gi' <<<"$out" || true)" "1"

out="$(run_install_volume exists 30Gi)"
check "re-run leaves the existing disk alone" "$(grep -c . <<<"$out" || true)" "0"
check "re-run exits 0"                        "$(cat "$STATE/rc")" "0"

exit $((fails > 0))
