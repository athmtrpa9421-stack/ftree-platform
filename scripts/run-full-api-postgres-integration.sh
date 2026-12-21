#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
PGDATA="${FTREE_TEST_PGDATA:-$ROOT/.tmp/pg-rls-integration-20261220/data}"
PGDATA="$(realpath -m "$PGDATA")"
PGLOG="$ROOT/.tmp/pg-rls-integration-20261220/postgres.log"
PORT="55439"
DB="ftree_full_api_it"
STARTED_BY_SCRIPT=0

case "$PGDATA" in
  "$ROOT"/.tmp/*) ;;
  *)
    echo "Refusing PostgreSQL data directory outside this repository's .tmp area." >&2
    exit 2
    ;;
esac
if [[ ! -s "$PGDATA/PG_VERSION" ]]; then
  echo "Disposable PostgreSQL cluster is missing; no database was created or restored." >&2
  exit 2
fi

if pg_ctl -D "$PGDATA" status >/dev/null 2>&1; then
  echo "Using already-running sandbox PostgreSQL cluster."
else
  echo "Starting only the sandbox PostgreSQL cluster on 127.0.0.1:$PORT."
  pg_ctl -D "$PGDATA" -o "-h 127.0.0.1 -p $PORT -c listen_addresses=127.0.0.1" -l "$PGLOG" start
  STARTED_BY_SCRIPT=1
fi

cleanup() {
  if [[ "$STARTED_BY_SCRIPT" -eq 1 ]]; then
    echo "Stopping sandbox PostgreSQL cluster started by this script."
    pg_ctl -D "$PGDATA" -m fast stop
  fi
}
trap cleanup EXIT

pg_isready -h 127.0.0.1 -p "$PORT"
TARGET="$(psql -U postgres -h 127.0.0.1 -p "$PORT" -d "$DB" -X -v ON_ERROR_STOP=1 -Atqc "SELECT current_database() || '|' || host(inet_server_addr()) || '|' || inet_server_port()")"
EXPECTED="$DB|127.0.0.1|$PORT"
if [[ "$TARGET" != "$EXPECTED" ]]; then
  echo "Refusing unexpected PostgreSQL target: $TARGET" >&2
  exit 3
fi

cd "$ROOT"
npm run test:postgres:full-api:run
