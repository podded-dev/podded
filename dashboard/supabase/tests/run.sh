#!/usr/bin/env bash
# Runs the database tests against a throwaway Postgres container.
# Usage: supabase/tests/run.sh        (needs Docker and psql)
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
migrations="$here/../migrations"
image="${PG_IMAGE:-postgres:15.4}"
name="dashboard-db-test-$$"

cleanup() { docker rm -f "$name" >/dev/null 2>&1 || true; }
trap cleanup EXIT

docker run -d --name "$name" -e POSTGRES_PASSWORD=test -p 127.0.0.1::5432 "$image" >/dev/null
port="$(docker port "$name" 5432/tcp | head -1 | sed 's/.*://')"
export PGPASSWORD=test
psql_cmd=(psql -h 127.0.0.1 -p "$port" -U postgres -v ON_ERROR_STOP=1 -q -X)

# The official image starts a temporary server for its init scripts, stops it, then starts the real
# one. Wait for the init to finish first, otherwise we can connect to the server that is about to stop.
for _ in $(seq 1 120); do
  if docker logs "$name" 2>&1 | grep -q 'PostgreSQL init process complete'; then break; fi
  sleep 0.5
done
for _ in $(seq 1 120); do
  if "${psql_cmd[@]}" -d postgres -c 'select 1' >/dev/null 2>&1; then break; fi
  sleep 0.5
done
"${psql_cmd[@]}" -d postgres -c 'select 1' >/dev/null

"${psql_cmd[@]}" -d postgres -f "$here/shim.sql"
# Globs expand in sorted order, which is the order migrations must run in.
for f in "$migrations"/*.sql; do
  echo "migration: $(basename "$f")"
  "${psql_cmd[@]}" -d postgres -f "$f"
done
for f in "$here"/*.test.sql; do
  echo "test: $(basename "$f")"
  "${psql_cmd[@]}" -d postgres -f "$f"
done

# Shell tests need real parallel connections (they cannot run inside one SQL transaction). They get
# the connection through the standard PG* variables.
export PGHOST=127.0.0.1 PGPORT="$port" PGUSER=postgres PGDATABASE=postgres
for f in "$here"/*.test.sh; do
  echo "test: $(basename "$f")"
  bash "$f"
done
echo "database tests passed"
