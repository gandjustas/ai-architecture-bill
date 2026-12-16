#!/usr/bin/env bash
# Clean run: reset DB schema, apply fixed schema, start service on 4425, run scenarios, stop service.
set -u
OUT="D:/Projects/sber-arch-conf-2026/experiment/http-check/qwentest-medium-free"
SVC="D:/Projects/sber-arch-conf-2026/experiment/build-check/qwentest-medium-free"
PSQL="/c/Program Files/PostgreSQL/18/bin/psql.exe"
DB=qwh_qwentest_medium_free
export DATABASE_URL="postgres://postgres@127.0.0.1:54329/$DB"
export PORT=4425

"$PSQL" -q -h 127.0.0.1 -p 54329 -U postgres -d "$DB" -v ON_ERROR_STOP=1 \
  -c "DROP SCHEMA public CASCADE; CREATE SCHEMA public;" || exit 1
"$PSQL" -q -h 127.0.0.1 -p 54329 -U postgres -d "$DB" -v ON_ERROR_STOP=1 -f "$OUT/schema_fixed.sql" || exit 1

cd "$SVC"
node dist/server.js > "$OUT/service.log" 2>&1 &
PID=$!
for i in $(seq 1 50); do
  curl -sf http://127.0.0.1:4425/health >/dev/null && break
  sleep 0.2
done
node "$OUT/scenarios.mjs" http://127.0.0.1:4425
kill $PID 2>/dev/null
wait $PID 2>/dev/null
echo "service stopped (pid $PID)"
