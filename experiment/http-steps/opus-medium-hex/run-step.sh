#!/bin/bash
# Запуск одного шага: bash run-step.sh NN
set -u
N="$1"
HERE="$(cd "$(dirname "$0")" && pwd)"
PG="/c/Program Files/PostgreSQL/18/bin"
PORT=$((5540 + 10#$N))
DB="hs_opus_medium_hex_$N"
SHA=$(awk -v n="$N" '$1==n{print $2}' "$HERE/steps.txt" | head -1)
cd "$HERE/$N/src" || exit 1
"$PG/dropdb" -h 127.0.0.1 -p 54329 -U postgres --if-exists "$DB"
"$PG/createdb" -h 127.0.0.1 -p 54329 -U postgres "$DB" || exit 1
export PORT DATABASE_URL="postgres://postgres@127.0.0.1:54329/$DB" AUTH_SECRET="http-steps-secret-0123456789abcdef" \
  PUBLIC_BASE_URL="http://127.0.0.1:$PORT" ADMIN_EMAIL="adminA@test.local" ADMIN_PASSWORD="adminA-pass-123" ADMIN_REGION=MOW
LOG="$HERE/$N.server.log"
echo "--- migrate" > "$LOG"
node dist/src/migrate.js >> "$LOG" 2>&1 || { echo "MIGRATE FAILED"; tail -5 "$LOG"; exit 3; }
echo "--- server" >> "$LOG"
node dist/src/main.js >> "$LOG" 2>&1 &
for i in $(seq 1 40); do curl -s -o /dev/null "http://127.0.0.1:$PORT/products" && break; sleep 0.5; done
curl -s -o /dev/null -w "products -> %{http_code}\n" "http://127.0.0.1:$PORT/products"
node "$HERE/scenarios-step.mjs" "$N" "http://127.0.0.1:$PORT" "$DB" "$HERE/$N.result.json" "$SHA"
PID=$(netstat -ano | grep "LISTENING" | grep ":$PORT " | awk '{print $NF}' | sort -u | head -1)
if [ -n "$PID" ]; then taskkill //PID "$PID" //F > /dev/null && echo "stopped pid $PID"; else echo "no listener on $PORT"; fi
