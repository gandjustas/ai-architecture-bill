#!/usr/bin/env bash
# Clean run: reset DB schema, start service on 4462 (schema is created by the service migrate()), run scenarios, stop service.
set -u
OUT="D:/Projects/sber-arch-conf-2026/experiment/http-check/qwen4localtest-medium-free"
SVC="D:/Projects/sber-arch-conf-2026/experiment/build-check/qwen4localtest-medium-free"
PSQL="/c/Program Files/PostgreSQL/18/bin/psql.exe"
DB=pih_qwen4localtest_medium_free
export DATABASE_URL="postgres://postgres@127.0.0.1:54329/$DB"
export PORT=4462

"$PSQL" -q -h 127.0.0.1 -p 54329 -U postgres -d "$DB" -v ON_ERROR_STOP=1 \
  -c "DROP SCHEMA public CASCADE; CREATE SCHEMA public;" || exit 1

cd "$SVC"
node dist/server.js > "$OUT/service.log" 2>&1 &
PID=$!
UP=0
for i in $(seq 1 50); do
  if curl -sf http://127.0.0.1:4462/health >/dev/null; then UP=1; break; fi
  sleep 0.2
done
if [ "$UP" = 1 ]; then
  node "$OUT/scenarios.mjs" http://127.0.0.1:4462
else
  echo "service did not start; see service.log"
fi
kill $PID 2>/dev/null
wait $PID 2>/dev/null
echo "service stopped (pid $PID)"
