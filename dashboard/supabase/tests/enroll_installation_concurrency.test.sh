#!/usr/bin/env bash
# Several machines enroll with the same token at the same moment (an agent retrying, two machines
# given the same command). Exactly one may get a key, and exactly one key may exist.
set -euo pipefail

psql_q=(psql -v ON_ERROR_STOP=1 -q -X -At)
org="ffffffff-5555-0000-0000-00000000000f"
callers=8

installation="$("${psql_q[@]}" <<SQL | tail -1
insert into public.organizations (id, name) values ('$org', 'Enroll Race Org');
set role service_role;
select installation_id from public.create_installation('$org', 'Racy', 'enroll-race-token', 86400);
SQL
)"

results_dir="$(mktemp -d)"
trap 'rm -rf "$results_dir"' EXIT

call() {
  # Each caller brings its own key; prints the installation id, or nothing when refused.
  "${psql_q[@]}" <<SQL > "$results_dir/$1" 2> "$results_dir/$1.err"
set role service_role;
select installation_id from public.enroll_installation('enroll-race-token', 'enroll-race-key-$1', 'v$1', 'c$1');
SQL
}

for i in $(seq 1 "$callers"); do call "$i" & done
wait

winners="$(cat "$results_dir"/? | grep -c . || true)"
errors="$(cat "$results_dir"/*.err | grep -c . || true)"
keys="$("${psql_q[@]}" -c "select count(*) from public.agent_credentials where installation_id = '$installation'")"
state="$("${psql_q[@]}" -c "select state from public.installations where id = '$installation'")"

fail=0
[ "$errors" = "0" ] || { echo "FAIL: $errors error line(s) from the callers:"; cat "$results_dir"/*.err; fail=1; }
[ "$winners" = "1" ] || { echo "FAIL: $callers simultaneous enrollments gave $winners winners, expected 1"; fail=1; }
[ "$keys" = "1" ] || { echo "FAIL: $keys keys exist for the installation, expected 1"; fail=1; }
[ "$state" = "connected" ] || { echo "FAIL: the installation is '$state', expected connected"; fail=1; }
[ "$fail" = "0" ] || exit 1
echo "  $callers simultaneous enrollments -> 1 winner, 1 key"
