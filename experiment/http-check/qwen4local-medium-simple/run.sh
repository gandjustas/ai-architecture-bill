#!/usr/bin/env bash
# Reset DB, apply schema.sql (README step 1), start the service on 4471, run scenarios.mjs, stop the service.
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
SVC="$HERE/../../build-check/nf-qwen4local-medium-simple"
PSQL="/c/Program Files/PostgreSQL/18/bin/psql.exe"
DB=postgres://postgres@127.0.0.1:54329/pihb_simple
PORT=4471

"$PSQL" -q -v ON_ERROR_STOP=1 -d "$DB" -c 'DROP SCHEMA public CASCADE; CREATE SCHEMA public;' || exit 1
"$PSQL" -q -v ON_ERROR_STOP=1 -d "$DB" -f "$SVC/schema.sql" || exit 1

cd "$SVC"
DATABASE_URL="$DB" JWT_SECRET=http-check-secret-0123456789 PORT=$PORT \
  node dist/index.js > "$HERE/service.log" 2>&1 &
PID=$!
for i in $(seq 1 30); do
  curl -s -o /dev/null http://127.0.0.1:$PORT/api/products && break
  sleep 1
done
cd "$HERE"
node scenarios.mjs
kill $PID 2>/dev/null
sleep 1
netstat -ano | grep ":$PORT .*LISTENING" || echo "port $PORT free"
