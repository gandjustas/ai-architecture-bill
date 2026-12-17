#!/usr/bin/env bash
# Reset DB, start the service on 4472 from the nf- copy, run scenarios.mjs, stop the service.
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
SVC="$HERE/../../build-check/nf-qwen4local-medium-free"
PSQL="/c/Program Files/PostgreSQL/18/bin/psql.exe"
DB=postgres://postgres@127.0.0.1:54329/pihb_free

"$PSQL" -q -d "$DB" -c 'DROP SCHEMA public CASCADE; CREATE SCHEMA public;' || exit 1

cd "$SVC"
# schema.sql is applied by the service itself on start (initDb)
DATABASE_URL="$DB" PORT=4472 JWT_SECRET=http-check-secret-0123456789 \
ADMIN_EMAIL=admina@test.local ADMIN_PASSWORD=AdminPass123 \
  node dist/index.js > "$HERE/server.log" 2>&1 &
PID=$!
UP=0
for i in $(seq 1 30); do
  if curl -s -o /dev/null http://127.0.0.1:4472/health; then UP=1; break; fi
  sleep 1
done
if [ "$UP" != 1 ]; then
  echo "service did not start"; cat "$HERE/server.log"; kill $PID 2>/dev/null; exit 1
fi
cd "$HERE"
node scenarios.mjs
RC=$?
kill $PID 2>/dev/null
sleep 1
netstat -ano | grep ':4472 .*LISTENING' || echo "port 4472 free"
exit $RC
