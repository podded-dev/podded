#!/usr/bin/env bash
# An installation is revoked while an enrollment is half way through: the token is spent and the
# agent key is created, but not committed yet. Once both have finished, no live key may be left on
# the revoked installation. Uses the real enroll_installation() function.
set -euo pipefail

psql_q=(psql -v ON_ERROR_STOP=1 -q -X -At)
org="eeeeeeee-4444-0000-0000-00000000000e"

installation="$("${psql_q[@]}" <<SQL | tail -1
insert into public.organizations (id, name) values ('$org', 'Revoke Race Org');
set role service_role;
select installation_id from public.create_installation('$org', 'Racy machine', 'revoke-race-hash', 86400);
SQL
)"

# Session 1: the real enrollment function, inside a transaction that stays open for 2 seconds.
"${psql_q[@]}" >/dev/null <<SQL &
set role service_role;
begin;
select installation_id from public.enroll_installation('revoke-race-hash', 'revoke-race-key', 'v', 'c');
select pg_sleep(2);
commit;
SQL
enrolling=$!

# Session 2: the revoke, started while session 1 is still holding its transaction.
sleep 0.7
"${psql_q[@]}" >/dev/null <<SQL
set role service_role;
select public.revoke_installation('$installation', '$org');
SQL
wait "$enrolling"

live="$("${psql_q[@]}" -c "select count(*) from public.agent_credentials where installation_id = '$installation' and revoked_at is null")"
total="$("${psql_q[@]}" -c "select count(*) from public.agent_credentials where installation_id = '$installation'")"

[ "$total" = "1" ] || { echo "FAIL: expected the enrollment to have created 1 key, found $total"; exit 1; }
[ "$live" = "0" ] || { echo "FAIL: a live key was left on a revoked installation"; exit 1; }
echo "  revoke during an enrollment -> the new key is revoked too"
