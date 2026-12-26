#!/usr/bin/env bash
# Runs selfcheck.sh against fake kubectl, helm and curl (tests/fakes-selfcheck).
# Usage: tests/selfcheck.test.sh
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
STATE="$(mktemp -d)"
trap 'rm -rf "$STATE"' EXIT
export PATH="$HERE/fakes-selfcheck:$PATH" KUBECONFIG=/dev/null PRIVATE_AI_ETC="$STATE/etc"
export FAKE_GROUPS="$STATE/groups.txt" FAKE_VALUES_JSON="$STATE/values.json"
fails=0
check() { if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1: expected '$3', got '$2'"; fails=$((fails+1)); fi; }
selfcheck() { "$HERE/../selfcheck.sh" "$@" 2>&1 || true; }
selfcheck_json() { "$HERE/../selfcheck.sh" --json "$@" 2>/dev/null || true; }

cat > "$FAKE_GROUPS" <<'G'
# comment
hr        a,embed
it        b,embed
legal     a,b
webui     a,b,c,embed
G
echo '{"models":{"chat":[{"alias":"a","ollama":"x"},{"alias":"b","ollama":"y"},{"alias":"c","ollama":"z"}],"embedding":{"alias":"embed","ollama":"e"}}}' > "$FAKE_VALUES_JSON"

out="$(selfcheck --groups "$FAKE_GROUPS")"
for line in "'hr' can use a" "'hr' is refused b" "'hr' is refused c" "'it' is refused a" "'it' can use b" \
            "'legal' can use a" "'legal' can use b" "'legal' is refused c" "document embeddings work"; do
  check "human output: $line" "$(grep -c -F "$line" <<<"$out")" "1"
done
check "per group: allowed models first, then refused" "$(grep -E "'legal'|'it'" <<<"$out" | sed -E "s/^ +//; s/ +/ /g" | tr '\n' ';')" "PASS 'it' can use b;PASS 'it' is refused a (HTTP 403);PASS 'it' is refused c (HTTP 403);PASS 'legal' can use a;PASS 'legal' can use b;PASS 'legal' is refused c (HTTP 403);"
check "webui is not checked" "$(grep -c -F "'webui'" <<<"$out")" "0"
check "summary line" "$(grep '^Result' <<<"$out")" "Result: 16 passed, 0 failed, 1 skipped"

json="$(selfcheck_json --groups "$FAKE_GROUPS")"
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
check "--json counts" "$(python3 -c 'import json,sys; j=json.loads(sys.argv[1]); print(j["passed"],j["failed"],j["skipped"],j["lockdown_enabled"])' "$json")" "16 0 1 False"

json="$(FAKE_LOCKDOWN=1 selfcheck_json --groups "$FAKE_GROUPS")"
check "lockdown_enabled follows the cluster" "$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])["lockdown_enabled"])' "$json")" "True"

printf 'ops a\n' > "$FAKE_GROUPS"
echo '{"models":{"chat":[{"alias":"a","ollama":"x"}],"embedding":{"alias":"embed","ollama":"e"}}}' > "$FAKE_VALUES_JSON"
out="$(selfcheck --groups "$FAKE_GROUPS")"
check "other groups and models work"  "$(grep -c -F "'ops' can use a" <<<"$out")" "1"
check "no group may use embeddings: skipped" "$(grep -c -F "SKIP  embeddings (no group may use 'embed')" <<<"$out")" "1"

json="$(FAKE_NO_KEY=ops selfcheck_json --groups "$FAKE_GROUPS")"
check "a failing run still prints JSON" "$(python3 -c 'import json,sys; j=json.loads(sys.argv[1]); print(j["skipped"] >= 1)' "$json")" "True"

mkdir -p "$STATE/etc"; printf 'etcgroup a\n' > "$STATE/etc/groups.txt"; printf 'etcgroup a\n' > "$FAKE_GROUPS"
out="$(selfcheck)"
check "default groups file is /etc/private-ai/groups.txt" "$(grep -c -F "'etcgroup' can use a" <<<"$out")" "1"

exit $((fails > 0))
