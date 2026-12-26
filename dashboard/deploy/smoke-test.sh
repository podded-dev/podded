#!/usr/bin/env bash
# Run after every deploy (the workflow does it; so can you): checks the public site over HTTPS.
# Usage: deploy/smoke-test.sh [https://app.podded.dev]
# curl is not given -k: an invalid certificate is a failure.
# No -e: a failed check is counted, and the script goes on to the next one.
set -uo pipefail
base="${1:-https://app.podded.dev}"
base="${base%/}"
fails=0

status() { curl -sS -o /dev/null -w '%{http_code}' --max-time 15 "$1"; }
check() { # name, got, accepted codes...
  local name="$1" got="$2"; shift 2
  local ok
  for ok in "$@"; do
    if [ "$got" = "$ok" ]; then echo "ok   $name ($got)"; return; fi
  done
  echo "FAIL $name: got '$got', expected $*"; fails=$((fails + 1))
}

body="$(curl -sS --max-time 15 "$base/api/health" || true)"
check "/api/health says ok" "$body" '{"status":"ok"}'
check "/login loads" "$(status "$base/login")" 200
# 503 is the "not available yet" answer when the release variables are missing or invalid.
install_status="$(status "$base/install.sh")"
check "/install.sh answers" "$install_status" 200 503
if [ "$install_status" = 503 ]; then
  echo "note: /install.sh is 503: the PRIVATE_AI_RELEASE_* variables are not set yet (deploy-dashboard set-release)"
fi

[ "$fails" -eq 0 ] || { echo "$fails check(s) failed"; exit 1; }
echo "smoke test passed"
