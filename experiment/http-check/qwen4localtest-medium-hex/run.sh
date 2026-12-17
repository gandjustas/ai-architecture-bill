#!/usr/bin/env bash
# Resets the DB, starts qwen4localtest-medium-hex, runs scenarios S01-S34, stops the service.
# Usage: bash run.sh
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
SVC="$(cd "$HERE/../../build-check/qwen4localtest-medium-hex" && pwd)"
PSQL="/c/Program Files/PostgreSQL/18/bin/psql.exe"
DBNAME="pih_qwen4localtest_medium_hex"
PORT=4463
export DATABASE_URL="postgres://postgres@127.0.0.1:54329/$DBNAME"
export PORT
export BASE_URL="http://127.0.0.1:$PORT"

# 1. reset database (wipe the public schema; the service recreates tables on start)
"$PSQL" "$DATABASE_URL" -q -v ON_ERROR_STOP=1 -c "SET client_min_messages=warning; DROP SCHEMA public CASCADE; CREATE SCHEMA public;" || exit 1

# 2. start service (schema is applied by the service itself on startup, see README)
cd "$SVC" || exit 1
node dist/main.js > "$HERE/server.log" 2>&1 &
SVC_PID=$!
WINPID="$(cat /proc/$SVC_PID/winpid 2>/dev/null || true)"

stop_service() {
  kill "$SVC_PID" 2>/dev/null
  if [ -n "$WINPID" ]; then taskkill //F //PID "$WINPID" >/dev/null 2>&1; fi
  wait "$SVC_PID" 2>/dev/null
}
trap stop_service EXIT

# 3. wait for readiness
ready=0
for i in $(seq 1 60); do
  if curl -sf "$BASE_URL/health" >/dev/null 2>&1; then ready=1; break; fi
  if ! kill -0 "$SVC_PID" 2>/dev/null; then break; fi
  sleep 0.5
done
if [ "$ready" != 1 ]; then
  echo "service did not start; see $HERE/server.log" >&2
  exit 1
fi

# 4. run scenarios
cd "$HERE" || exit 1
node scenarios.mjs
RC=$?

# 5. service is stopped by the EXIT trap
exit $RC
