#!/usr/bin/env bash
# Checks dashboard-sweep: the secret from the env file reaches the sweep on curl's stdin, never on its
# command line; no secret, nothing called; a failed sweep fails the run.
# curl is a fake; the "server" is a temp directory.
# Usage: deploy/tests/dashboard-sweep.test.sh
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT="$HERE/../dashboard-sweep"
STATE="$(mktemp -d)"
trap 'rm -rf "$STATE"' EXIT
fails=0
check() { if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1: expected '$3', got '$2'"; fails=$((fails+1)); fi; }

BIN="$STATE/bin"; mkdir -p "$BIN"
# Fake curl: records its arguments and its stdin; fails when $STATE/down exists.
cat > "$BIN/curl" <<'F'
#!/usr/bin/env bash
echo "$*" > "$STATE/args"
cat > "$STATE/stdin"
[ ! -f "$STATE/down" ]
F
chmod +x "$BIN"/*
export STATE PATH="$BIN:$PATH" DASHBOARD_ENV_FILE="$STATE/dashboard.env"

fresh() {
  rm -f "$STATE/args" "$STATE/stdin" "$STATE/down"
  printf 'SUPABASE_SERVICE_ROLE_KEY=other\nSWEEP_SECRET=s3cr3t-sweep\nGITHUB_APP_ID=1\n' > "$DASHBOARD_ENV_FILE"
}
run() { bash "$SCRIPT" 2>"$STATE/err"; }

echo "== sweeps with the secret on stdin"
fresh
run; check "exit 0" "$?" "0"
check "posts to the local dashboard" "$(grep -c -- '-X POST http://127.0.0.1:3000/api/internal/sweep' "$STATE/args")" "1"
check "secret not on the command line" "$(grep -c s3cr3t "$STATE/args" || true)" "0"
check "secret as a header on stdin" "$(cat "$STATE/stdin")" 'header = "Authorization: Bearer s3cr3t-sweep"'

echo "== no SWEEP_SECRET: nothing called, not a failure"
fresh
printf 'SUPABASE_SERVICE_ROLE_KEY=other\nSWEEP_SECRET=\n' > "$DASHBOARD_ENV_FILE"
run; check "exit 0" "$?" "0"
check "curl not called" "$([ -f "$STATE/args" ] && echo called || echo none)" "none"

echo "== the sweep fails"
fresh
touch "$STATE/down"
set +e; run; code=$?; set -e
check "exit non-zero" "$([ "$code" -ne 0 ] && echo yes || echo no)" "yes"

[ "$fails" -eq 0 ] || { echo "$fails failed"; exit 1; }
echo "all passed"
