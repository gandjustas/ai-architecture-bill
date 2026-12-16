#!/usr/bin/env bash
# Clean-schema run: reset DB schema, apply schema_fix.sql, start service on 4407, run scenarios, stop service.
set -u
OUT="D:/Projects/sber-arch-conf-2026/experiment/http-check/ct-sonnet-medium-simple"
SVC="D:/Projects/sber-arch-conf-2026/experiment/build-check/ct-sonnet-medium-simple"
DB="postgres://postgres@127.0.0.1:54329/cth_sonnet_medium_simple"
PSQL="/c/Program Files/PostgreSQL/18/bin/psql.exe"
PORT=4407

"$PSQL" "$DB" -q -v ON_ERROR_STOP=1 -c "DROP SCHEMA public CASCADE; CREATE SCHEMA public;" || exit 1
"$PSQL" "$DB" -q -v ON_ERROR_STOP=1 -f "$OUT/schema_fix.sql" || exit 1

cd "$SVC"
DATABASE_URL="$DB" PORT=$PORT JWT_SECRET=check-secret ADMIN_EMAIL=adminA@test.local \
  node dist/index.js > "$OUT/service.log" 2>&1 &
for i in $(seq 1 30); do
  netstat -ano | grep -q "127.0.0.1:$PORT .*LISTENING\|0.0.0.0:$PORT .*LISTENING\|\[::\]:$PORT .*LISTENING" && break
  sleep 0.5
done
SPID=$(netstat -ano | grep ":$PORT " | grep LISTENING | awk '{print $NF}' | head -1)
echo "service winpid=$SPID"

cd "$OUT"
node scenarios.mjs
RC=$?

if [ -n "$SPID" ]; then taskkill //PID "$SPID" //F > /dev/null; fi
sleep 1
netstat -ano | grep ":$PORT " | grep LISTENING && echo "WARNING: port still busy" || echo "port $PORT free"
exit $RC
