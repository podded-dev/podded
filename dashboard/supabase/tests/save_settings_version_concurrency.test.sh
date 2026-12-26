#!/usr/bin/env bash
# Simultaneous saves for one installation.
#  1. Sessions that re-read the latest version and retry on a conflict: each save gets its own
#     version, with no duplicate-key failure and no gaps.
#  2. Sessions that all save on top of the same version: exactly one wins, the rest are conflicts
#     (so two identical saves can never both be stored).
set -euo pipefail

psql_q=(psql -v ON_ERROR_STOP=1 -q -X -At)
org="aaaaaaaa-7777-0000-0000-00000000000a"
busy="aaaaaaaa-7777-0000-0000-000000000001"
contested="aaaaaaaa-7777-0000-0000-000000000002"
sessions=8
saves_each=10

"${psql_q[@]}" >/dev/null <<SQL
insert into public.organizations (id, name) values ('$org', 'Save Race Org');
insert into public.installations (id, org_id, name) values
  ('$busy', '$org', 'Busy'), ('$contested', '$org', 'Contested');
select * from public.save_settings_version('$contested', '$org', '{"n": 1}', null, null);
SQL

results_dir="$(mktemp -d)"
trap 'rm -rf "$results_dir"' EXIT

# 1. every save reads the latest version, saves on top of it, and tries again after a conflict
run_busy() {
  {
    echo "set role service_role;"
    for i in $(seq 1 "$saves_each"); do
      cat <<SQL
do \$\$
declare r record; base integer;
begin
  loop
    select max(version) into base from public.settings_versions where installation_id = '$busy';
    select * into r from public.save_settings_version('$busy', '$org', '{"session": $1, "n": $i}', null, base);
    exit when r.out_status = 'saved';
    if r.out_status <> 'conflict' then raise exception 'unexpected status %', r.out_status; end if;
  end loop;
end \$\$;
SQL
    done
  } | "${psql_q[@]}" 2> "$results_dir/busy$1.err"
}

# 2. everyone saves on top of version 1 of the contested installation, with identical settings
run_contested() {
  echo "set role service_role;
select out_status from public.save_settings_version('$contested', '$org', '{\"n\": 2}', null, 1);" \
    | "${psql_q[@]}" > "$results_dir/contested$1" 2> "$results_dir/contested$1.err"
}

for i in $(seq 1 "$sessions"); do run_busy "$i" & done
for i in $(seq 1 "$sessions"); do run_contested "$i" & done
wait

total=$((sessions * saves_each))
errors="$(cat "$results_dir"/*.err | grep -c . || true)"
stored="$("${psql_q[@]}" -c "select count(*) from public.settings_versions where installation_id = '$busy'")"
highest="$("${psql_q[@]}" -c "select max(version) from public.settings_versions where installation_id = '$busy'")"
distinct_saves="$("${psql_q[@]}" -c "select count(distinct settings) from public.settings_versions where installation_id = '$busy'")"
won="$(cat "$results_dir"/contested? | grep -c '^saved$' || true)"
conflicts="$(cat "$results_dir"/contested? | grep -c '^conflict$' || true)"
contested_rows="$("${psql_q[@]}" -c "select count(*) from public.settings_versions where installation_id = '$contested'")"

fail=0
[ "$errors" = "0" ] || { echo "FAIL: $errors error line(s) from the sessions:"; cat "$results_dir"/*.err; fail=1; }
[ "$stored" = "$total" ] || { echo "FAIL: $stored versions stored, expected $total"; fail=1; }
[ "$highest" = "$total" ] || { echo "FAIL: highest version is $highest, expected $total (a gap)"; fail=1; }
[ "$distinct_saves" = "$total" ] || { echo "FAIL: $distinct_saves different saves stored, expected $total"; fail=1; }
[ "$won" = "1" ] || { echo "FAIL: $won contested saves won, expected exactly 1"; fail=1; }
[ "$conflicts" = "$((sessions - 1))" ] || { echo "FAIL: $conflicts conflicts, expected $((sessions - 1))"; fail=1; }
[ "$contested_rows" = "2" ] || { echo "FAIL: $contested_rows contested versions stored, expected 2"; fail=1; }
[ "$fail" = "0" ] || exit 1
echo "  $total retrying saves -> $total distinct versions, no gaps; $sessions identical saves on one base -> 1 winner, $((sessions - 1)) conflicts"
