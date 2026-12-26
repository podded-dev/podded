#!/usr/bin/env bash
# Checks install.sh --values and the default files in /etc/private-ai (here: $PRIVATE_AI_ETC).
# install.sh is sourced (its main() does not run) and helm is a fake that logs every call.
# Usage: tests/install-values.test.sh
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
STATE="$(mktemp -d)"
trap 'rm -rf "$STATE"' EXIT
fails=0
check() { if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1: expected '$3', got '$2'"; fails=$((fails+1)); fi; }

# $1 = etc dir, $2.. = install.sh options. Prints the helm calls of one apply + one model listing.
helm_calls() {
  local etc="$1"; shift
  : > "$STATE/calls"
  (
    export PRIVATE_AI_ETC="$etc"
    # shellcheck source=../install.sh
    source "$HERE/../install.sh" "$@"
    helm() { echo "helm $*" >> "$STATE/calls"; }
    helm_apply true
    desired_models
  ) >/dev/null 2>&1 || true
  cat "$STATE/calls"
}
count() { grep -c -- "$1" <<<"$2" || true; }

empty="$STATE/empty"; mkdir -p "$empty"
full="$STATE/full";   mkdir -p "$full"
touch "$full/groups.txt" "$full/models.values.yaml"
custom="$STATE/custom.yaml"; touch "$custom"

out="$(helm_calls "$empty")"
check "no values file by default"            "$(count -- '-f ' "$out")" "0"

out="$(helm_calls "$empty" --values "$custom")"
check "--values reaches helm upgrade"        "$(grep 'helm upgrade' <<<"$out" | grep -c -- "-f $custom")" "1"
check "--values reaches helm template"       "$(grep 'helm template' <<<"$out" | grep -c -- "-f $custom")" "1"

out="$(helm_calls "$full")"
check "default file reaches helm upgrade"    "$(grep 'helm upgrade' <<<"$out" | grep -c -- "-f $full/models.values.yaml")" "1"
check "default file reaches helm template"   "$(grep 'helm template' <<<"$out" | grep -c -- "-f $full/models.values.yaml")" "1"

out="$(helm_calls "$full" --values "$custom")"
check "--values beats the default file"      "$(count "$full/models.values.yaml" "$out")" "0"

group_file() {
  (
    export PRIVATE_AI_ETC="$1"; shift
    source "$HERE/../install.sh" "$@"
    echo "$GROUPS_FILE"
  ) 2>&1
}
check "default groups file is used"          "$(group_file "$full")" "$full/groups.txt"
check "--groups beats the default"           "$(group_file "$full" --groups /x/g.txt)" "/x/g.txt"
check "shipped groups.txt without defaults"  "$(group_file "$empty")" "$(cd "$HERE/.." && pwd)/groups.txt"

exit $((fails > 0))
