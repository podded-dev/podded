#!/usr/bin/env bash
# Several sessions spend the same enrollment token at the same moment (an agent retrying, two
# machines given the same command). Exactly one may get the installation.
set -euo pipefail

psql_q=(psql -v ON_ERROR_STOP=1 -q -X -At)
org="dddddddd-3333-0000-0000-00000000000d"
callers=8

"${psql_q[@]}" >/dev/null <<SQL
insert into public.organizations (id, name) values ('$org', 'Race Org');
set role service_role;
select public.create_installation('$org', 'Race machine', 'race-hash', 86400);
SQL

results_dir="$(mktemp -d)"
trap 'rm -rf "$results_dir"' EXIT

call() {
  # One connection as the service role; prints the installation id, or nothing when refused.
  "${psql_q[@]}" <<SQL > "$results_dir/$1" 2> "$results_dir/$1.err"
set role service_role;
select installation_id from public.consume_enrollment_token('race-hash');
SQL
}

for i in $(seq 1 "$callers"); do call "$i" & done
wait

winners="$(cat "$results_dir"/? | grep -c . || true)"
distinct="$(cat "$results_dir"/? | sort -u | grep -c . || true)"
errors="$(cat "$results_dir"/*.err | grep -c . || true)"
used="$("${psql_q[@]}" -c "select count(*) from public.enrollment_tokens where token_hash = 'race-hash' and used_at is not null")"

fail=0
[ "$errors" = "0" ] || { echo "FAIL: $errors error line(s) from the callers:"; cat "$results_dir"/*.err; fail=1; }
[ "$winners" = "1" ] || { echo "FAIL: $callers simultaneous calls gave the installation to $winners callers, expected 1"; fail=1; }
[ "$distinct" = "1" ] || { echo "FAIL: the winner(s) got $distinct different installation ids, expected 1"; fail=1; }
[ "$used" = "1" ] || { echo "FAIL: the token is marked used $used times, expected 1"; fail=1; }
[ "$fail" = "0" ] || exit 1
echo "  $callers simultaneous calls -> 1 winner, token spent once"
