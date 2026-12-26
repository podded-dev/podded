#!/usr/bin/env bash
# Checks deploy-dashboard: deploy, automatic rollback, manual rollback, set-release, SSH restriction.
# docker, curl, sleep and flock are fakes; the "server" is a temp directory.
# Usage: deploy/tests/deploy-dashboard.test.sh
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT="$HERE/../deploy-dashboard"
STATE="$(mktemp -d)"
trap 'rm -rf "$STATE"' EXIT
fails=0
check() { if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1: expected '$3', got '$2'"; fails=$((fails+1)); fi; }

A=$(printf 'a%.0s' {1..40}); B=$(printf 'b%.0s' {1..40}); BAD=$(printf 'c%.0s' {1..40})
REPO=ghcr.io/owner/repo/dashboard

BIN="$STATE/bin"; mkdir -p "$BIN"
# Fake docker: the running container's image is kept in $STATE/running; pulled images in $STATE/images.
cat > "$BIN/docker" <<'F'
#!/usr/bin/env bash
echo "docker $*" >> "$STATE/calls"
case "$1" in
  pull) grep -q ':d\{40\}$' <<<"$2" && exit 1; echo "$2" >> "$STATE/images" ;;
  run) for a in "$@"; do last="$a"; done; echo "$last" > "$STATE/running" ;;
  rm) rm -f "$STATE/running" ;;
  rmi) grep -vx "$2" "$STATE/images" > "$STATE/images.new" || true; mv "$STATE/images.new" "$STATE/images" ;;
  images) cat "$STATE/images" ;;
  image) grep -qx "$3" "$STATE/images" ;;
  login) cat > "$STATE/login-stdin" ;;
esac
exit 0
F
# Fake curl: healthy unless the running image is the "bad" one (cccc...).
cat > "$BIN/curl" <<'F'
#!/usr/bin/env bash
[ -f "$STATE/running" ] && ! grep -q ':c\{40\}$' "$STATE/running"
F
printf '#!/usr/bin/env bash\nexit 0\n' > "$BIN/sleep"
printf '#!/usr/bin/env bash\nexit 0\n' > "$BIN/flock"
chmod +x "$BIN"/*
export STATE PATH="$BIN:$PATH"

cat > "$STATE/deploy.conf" <<F
IMAGE_REPO=$REPO
ENV_FILE=$STATE/dashboard.env
HEALTH_URL=https://app.example.com/api/health
STATE_DIR=$STATE/lib
HEALTH_WAIT_SECONDS=4
F
export DASHBOARD_CONF="$STATE/deploy.conf"

fresh() {
  rm -rf "${STATE:?}/lib" "$STATE/running" "$STATE/calls" "$STATE/login-stdin"
  printf '%s:%s\n%s:%s\n%s:%s\n' "$REPO" "$A" "$REPO" "$B" "$REPO" "$BAD" > "$STATE/images"
  install -m 600 /dev/null "$STATE/dashboard.env"
  printf 'SUPABASE_SERVICE_ROLE_KEY=secret\nPRIVATE_AI_RELEASE_VERSION=0.0.1\n' > "$STATE/dashboard.env"
  : > "$STATE/calls"
}
run() { bash "$SCRIPT" "$@" 2>"$STATE/err"; }
running() { sed "s|$REPO:||" "$STATE/running" 2>/dev/null || true; }

# --- deploy ---
fresh
echo "ghs_token" | run deploy "$A"
check "deploy starts the new image" "$(running)" "$A"
check "deploy records the current sha" "$(cat "$STATE/lib/current")" "$A"
check "registry token comes from stdin" "$(cat "$STATE/login-stdin")" "ghs_token"
check "container binds 127.0.0.1 only" "$(grep -c -- '-p 127.0.0.1:3000:3000' "$STATE/calls")" "1"
check "container has log rotation" "$(grep -c 'max-size=10m' "$STATE/calls")" "1"
check "logs out of the registry afterwards" "$(grep -c 'docker logout' "$STATE/calls")" "1"

echo | run deploy "$B"
check "second deploy switches" "$(running)" "$B"
check "previous is recorded" "$(cat "$STATE/lib/previous")" "$A"

# --- broken image rolls back automatically ---
status=0; echo | run deploy "$BAD" || status=$?
check "broken image fails the deploy" "$status" "1"
check "broken image: previous one is back" "$(running)" "$B"
check "broken image: current unchanged" "$(cat "$STATE/lib/current")" "$B"

# --- an image that cannot be pulled fails before touching the running container ---
status=0; echo | run deploy "$(printf 'd%.0s' {1..40})" || status=$?
check "unpullable image fails the deploy" "$status" "1"
check "unpullable image: running container untouched" "$(running)" "$B"

# --- manual rollback, and again to go forward ---
run rollback
check "rollback puts the previous image back" "$(running)" "$A"
run rollback
check "rollback again goes forward" "$(running)" "$B"

# --- invalid sha ---
status=0; echo | run deploy "latest" || status=$?
check "rejects a non-sha tag" "$status" "1"

# --- SSH restriction ---
status=0; SSH_ORIGINAL_COMMAND="rollback" run || status=$?
check "SSH: rollback refused" "$status" "1"
status=0; SSH_ORIGINAL_COMMAND="deploy $A; rm -rf /" run || status=$?
check "SSH: extra words refused" "$status" "1"
status=0; SSH_ORIGINAL_COMMAND="bash" run || status=$?
check "SSH: a shell is refused" "$status" "1"
echo | SSH_ORIGINAL_COMMAND="deploy $A" run
check "SSH: deploy <sha> works" "$(running)" "$A"

# --- set-release ---
fresh; echo | run deploy "$A"
SHA256=$(printf 'f%.0s' {1..64})
run set-release 1.2.3 "$SHA256" https://example.com/releases
check "set-release writes the version" "$(grep '^PRIVATE_AI_RELEASE_VERSION=' "$STATE/dashboard.env")" "PRIVATE_AI_RELEASE_VERSION=1.2.3"
check "set-release writes the sha256" "$(grep '^PRIVATE_AI_RELEASE_SHA256=' "$STATE/dashboard.env")" "PRIVATE_AI_RELEASE_SHA256=$SHA256"
check "set-release keeps other values" "$(grep -c '^SUPABASE_SERVICE_ROLE_KEY=secret$' "$STATE/dashboard.env")" "1"
check "set-release keeps mode 600" "$(stat -c %a "$STATE/dashboard.env" 2>/dev/null || stat -f %Lp "$STATE/dashboard.env")" "600"
status=0; run set-release v1.2.3 "$SHA256" || status=$?
check "set-release rejects a leading v" "$status" "1"
status=0; run set-release 1.2.3 abc || status=$?
check "set-release rejects a short sha256" "$status" "1"

# --- the logs never print env file values ---
check "secret value never printed" "$(grep -c 'secret' "$STATE/err" || true)" "0"

[ "$fails" -eq 0 ] || { echo "$fails failed"; exit 1; }
echo "all passed"
