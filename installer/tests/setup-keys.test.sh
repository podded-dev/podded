#!/usr/bin/env bash
# Runs scripts/setup-keys.sh against a fake kubectl and a fake gateway (tests/fakes).
# Usage: tests/setup-keys.test.sh
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
FAKE_STATE="$(mktemp -d)"
export FAKE_STATE
trap 'rm -rf "$FAKE_STATE"' EXIT
export PATH="$HERE/fakes:$PATH" KUBECONFIG=/dev/null
GROUPS_FILE="$FAKE_STATE/groups.txt"
fails=0

run() { "$HERE/../scripts/setup-keys.sh" "$GROUPS_FILE" >"$FAKE_STATE/out" 2>&1 || { cat "$FAKE_STATE/out"; exit 1; }; }
secret() { cat "$FAKE_STATE/secrets/key-$1" 2>/dev/null || true; }
models_of() { python3 -c 'import json,sys
k=json.load(open(sys.argv[1]+"/keys.json"))
print(",".join(next((v["models"] for v in k.values() if v["alias"]==sys.argv[2]),["<none>"])))' "$FAKE_STATE" "$1"; }
check() { if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1: expected '$3', got '$2'"; fails=$((fails+1)); fi; }

printf 'hr a,b\nit a\n' > "$GROUPS_FILE"; run
hr_key="$(secret hr)"; it_key="$(secret it)"
check "creates keys for new groups" "$(models_of hr)|$(models_of it)" "a,b|a"

printf 'hr a,b\nit a,c\n' > "$GROUPS_FILE"; run
check "changed models update the existing key"  "$(models_of it)" "a,c"
check "updated key keeps its value"             "$(secret it)" "$it_key"
check "unchanged group keeps its key value"     "$(secret hr)" "$hr_key"

printf 'hr b,a\nit a,c\n' > "$GROUPS_FILE"; run
check "reordered models count as unchanged" "$(grep -c 'Updated key-hr' "$FAKE_STATE/out")" "0"

printf 'hr a,b\n' > "$GROUPS_FILE"; run
check "removed group's key leaves the gateway" "$(models_of it)" "<none>"
check "removed group's secret is deleted"      "$([ -e "$FAKE_STATE/secrets/key-it" ] && echo yes || echo no)" "no"
check "remaining group untouched"              "$(secret hr)" "$hr_key"

rm "$FAKE_STATE/keys.json"; run
check "key unknown to the gateway is recreated" "$(models_of hr)" "a,b"

printf '# nothing\n' > "$GROUPS_FILE"
if "$HERE/../scripts/setup-keys.sh" "$GROUPS_FILE" >/dev/null 2>&1; then r=ran; else r=refused; fi
check "an empty groups file removes nothing" "$r|$(secret hr | wc -c | tr -d ' ')" "refused|$(secret hr | wc -c | tr -d ' ')"
check "the key survived" "$(models_of hr)" "a,b"

exit $((fails > 0))
