#!/usr/bin/env bash
# Usage: run-step.sh NN  — fresh DB, migrate, start service, run scenarios, stop service (by PID on own port).
set -u
N="${1:?step}"
HERE="$(cd "$(dirname "$0")" && pwd)"
PORT=$((5480 + 10#$N))
DB="hs_opus_high_hex_$N"
PG="/c/Program Files/PostgreSQL/18/bin"
COMMIT=$(grep "^$N " "$HERE/steps.txt" | head -1 | cut -d' ' -f2)
export DATABASE_URL="postgres://postgres@127.0.0.1:54329/$DB"
export PORT AUTH_TOKEN_SECRET="http-steps-secret-0123456789abcdef0123456789" ADMIN_EMAIL=admina@example.com ADMIN_PASSWORD=AdminPass123
export ADMIN_REGION=RU-MOW PUBLIC_BASE_URL="http://127.0.0.1:$PORT"
"$PG/dropdb" -h 127.0.0.1 -p 54329 -U postgres --if-exists "$DB"
"$PG/createdb" -h 127.0.0.1 -p 54329 -U postgres "$DB" || exit 1
cd "$HERE/$N/src" || exit 1
LOG="$HERE/$N.server.log"
{ echo "== migrate"; node dist/platform/db/migrate.js; echo "== migrate exit $?"; echo "== server"; } > "$LOG" 2>&1
node dist/main.js >> "$LOG" 2>&1 &
for i in $(seq 1 40); do curl -s -o /dev/null "http://127.0.0.1:$PORT/health" && break; sleep 0.5; done
STEP=$N BASE_URL="http://127.0.0.1:$PORT" DB_NAME="$DB" RESULT_PATH="$HERE/$N.result.json" COMMIT="$COMMIT" node "$HERE/scenarios-step.mjs" > "$HERE/$N.scenarios.log" 2>&1
tail -1 "$HERE/$N.scenarios.log"
PID=$(netstat -ano | grep "LISTENING" | grep -E "[:.]$PORT\s" | awk '{print $NF}' | sort -u | head -1)
if [ -n "$PID" ]; then taskkill //PID "$PID" //F > /dev/null && echo "stopped pid $PID (port $PORT)"; else echo "no listener on $PORT"; fi
