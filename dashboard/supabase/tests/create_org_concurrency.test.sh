#!/usr/bin/env bash
# Several sessions call create_organization() as the same user at the same moment (a double click,
# a retry, two tabs). Exactly one organization must come out of it, and every call must return it.
set -euo pipefail

psql_q=(psql -v ON_ERROR_STOP=1 -q -X -At)
user_id="cccccccc-2222-0000-0000-000000000001"
callers=8

"${psql_q[@]}" -c "insert into auth.users (id, email) values ('$user_id', 'race@example.test')" >/dev/null

results_dir="$(mktemp -d)"
trap 'rm -rf "$results_dir"' EXIT

call() {
  # One connection, logged in as the user, calling the function; prints the returned id.
  "${psql_q[@]}" <<SQL > "$results_dir/$1" 2> "$results_dir/$1.err"
set role authenticated;
select set_config('request.jwt.claims', '{"sub": "$user_id"}', false) \\g /dev/null
select public.create_organization('Race Co $1');
SQL
}

for i in $(seq 1 "$callers"); do call "$i" & done
wait

orgs="$("${psql_q[@]}" -c "select count(*) from public.organizations where name like 'Race Co %'")"
members="$("${psql_q[@]}" -c "select count(*) from public.memberships where user_id = '$user_id'")"
distinct_returned="$(cat "$results_dir"/? | sort -u | grep -c . || true)"
errors="$(cat "$results_dir"/*.err | grep -c . || true)"

fail=0
[ "$errors" = "0" ] || { echo "FAIL: $errors error line(s) from the callers:"; cat "$results_dir"/*.err; fail=1; }
[ "$orgs" = "1" ] || { echo "FAIL: $callers simultaneous calls created $orgs organizations, expected 1"; fail=1; }
[ "$members" = "1" ] || { echo "FAIL: the user has $members memberships, expected 1"; fail=1; }
[ "$distinct_returned" = "1" ] || { echo "FAIL: the calls returned $distinct_returned different organization ids, expected 1"; fail=1; }
[ "$fail" = "0" ] || exit 1
echo "  $callers simultaneous calls -> 1 organization, 1 membership, 1 returned id"
