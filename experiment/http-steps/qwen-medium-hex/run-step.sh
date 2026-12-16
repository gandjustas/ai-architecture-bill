#!/usr/bin/env bash
# Usage: run-step.sh NN   — fresh DB, start service of step NN on port 5300+NN, run scenarios, stop service.
set -u
NN="$1"
HERE="$(cd "$(dirname "$0")" && pwd)"
RUNS="$HERE/../../runs/qwen-medium-hex"
PG="/c/Program Files/PostgreSQL/18/bin"
DBNAME="hs_qwen_medium_hex_$NN"
DB="postgres://postgres@127.0.0.1:54329/$DBNAME"
PORT=$((5300 + 10#$NN))
SHA=$(git -C "$RUNS" log --format=%h --abbrev=7 --grep "^step $NN$" -1)

"$PG/dropdb.exe" -h 127.0.0.1 -p 54329 -U postgres --if-exists "$DBNAME"
"$PG/createdb.exe" -h 127.0.0.1 -p 54329 -U postgres "$DBNAME"

cd "$HERE/$NN/src"
DATABASE_URL="$DB" TOKEN_SECRET=http-steps-secret-0123456789 PORT=$PORT \
ADMIN_EMAIL=admina@test.local ADMIN_PASSWORD=AdminPass123 ADMIN_REGION=A \
  node dist/main.js > "$HERE/$NN.server.log" 2>&1 &
up=0
for i in $(seq 1 30); do
  curl -s -o /dev/null "http://127.0.0.1:$PORT/api/products" && { up=1; break; }
  sleep 1
done
echo "step $NN sha $SHA port $PORT up=$up"
cd "$HERE"
if [ $up = 1 ]; then
  STEP=$NN BASE="http://127.0.0.1:$PORT/api" DB_URL="$DB" OUT="$HERE/$NN.result.json" COMMIT="$SHA" \
  STARTUP_FIXES="${STARTUP_FIXES:-[]}" STARTUP_NOTES="${STARTUP_NOTES:-}" node scenarios-step.mjs
fi
PID=$(netstat -ano | grep "[:.]$PORT .*LISTENING" | awk '{print $NF}' | head -1)
[ -n "$PID" ] && taskkill //PID "$PID" //F
sleep 1
netstat -ano | grep ":$PORT .*LISTENING" || echo "port $PORT free"
