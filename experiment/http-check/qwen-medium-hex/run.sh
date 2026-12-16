#!/usr/bin/env bash
# Clean DB schema, start the service on 4423, run scenarios.mjs, stop the service.
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
SVC="$HERE/../../build-check/qwen-medium-hex"
PSQL="/c/Program Files/PostgreSQL/18/bin/psql.exe"
DB=postgres://postgres@127.0.0.1:54329/qwh_qwen_medium_hex

"$PSQL" -q -d "$DB" -c 'DROP SCHEMA public CASCADE; CREATE SCHEMA public;'

cd "$SVC"
DATABASE_URL="$DB" TOKEN_SECRET=http-check-secret-0123456789 PORT=4423 \
ADMIN_EMAIL=admina@test.local ADMIN_PASSWORD=AdminPass123 ADMIN_REGION=A \
  node dist/main.js > "$HERE/service.log" 2>&1 &
PID=$!
for i in $(seq 1 30); do
  curl -s -o /dev/null http://127.0.0.1:4423/api/products && break
  sleep 1
done
cd "$HERE"
node scenarios.mjs
kill $PID 2>/dev/null
sleep 1
netstat -ano | grep ':4423 .*LISTENING' || echo "port 4423 free"
