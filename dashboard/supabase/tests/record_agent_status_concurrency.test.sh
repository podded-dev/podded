#!/usr/bin/env bash
# Several reports for one installation arrive at the same moment (an agent retrying, a slow
# request overtaken by the next poll). None may fail, and the table may never keep more than the
# limit afterwards.
set -euo pipefail

psql_q=(psql -v ON_ERROR_STOP=1 -q -X -At)
org="aaaaaaaa-6666-0000-0000-00000000000a"
installation="aaaaaaaa-6666-0000-0000-000000000001"
sessions=8
reports_each=10
keep=5

"${psql_q[@]}" >/dev/null <<SQL
insert into public.organizations (id, name) values ('$org', 'Status Race Org');
insert into public.installations (id, org_id, name) values ('$installation', '$org', 'Racy');
SQL

results_dir="$(mktemp -d)"
trap 'rm -rf "$results_dir"' EXIT

run() {
  {
    echo "set role service_role;"
    for _ in $(seq 1 "$reports_each"); do
      echo "select public.record_agent_status('$installation', null, 'ok', null, 'v$1', 'c', '{}', $keep);"
    done
  } | "${psql_q[@]}" > "$results_dir/$1" 2> "$results_dir/$1.err"
}

for i in $(seq 1 "$sessions"); do run "$i" & done
wait

errors="$(cat "$results_dir"/*.err | grep -c . || true)"
refused="$(cat "$results_dir"/? | grep -c '^f$' || true)"
accepted="$(cat "$results_dir"/? | grep -c '^t$' || true)"
kept="$("${psql_q[@]}" -c "select count(*) from public.status_reports where installation_id = '$installation'")"

fail=0
[ "$errors" = "0" ] || { echo "FAIL: $errors error line(s) from the sessions:"; cat "$results_dir"/*.err; fail=1; }
[ "$refused" = "0" ] || { echo "FAIL: $refused report(s) were refused"; fail=1; }
[ "$accepted" = "$((sessions * reports_each))" ] || { echo "FAIL: $accepted reports accepted, expected $((sessions * reports_each))"; fail=1; }
[ "$kept" = "$keep" ] || { echo "FAIL: $kept reports kept, expected exactly $keep"; fail=1; }
[ "$fail" = "0" ] || exit 1
echo "  $((sessions * reports_each)) simultaneous reports -> all accepted, exactly $keep kept"
