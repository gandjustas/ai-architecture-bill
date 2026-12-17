#!/usr/bin/env bash
# Usage: run-step.sh NN - чистая база, seed, сервис шага NN на порту 5640+NN, сценарии, остановка своего сервера.
set -u
NN="$1"
HERE="$(cd "$(dirname "$0")" && pwd)"
RUNS="$HERE/../../runs/qwen4local-medium-hex"
PG="/c/Program Files/PostgreSQL/18/bin"
DBNAME="hs_qwen4local_medium_hex_$NN"
DB="postgres://postgres@127.0.0.1:54329/$DBNAME"
PORT=$((5640 + 10#$NN))
SHA=$(git -C "$RUNS" log --format=%h --abbrev=7 --grep "^step $NN$" -1)

"$PG/dropdb.exe" -h 127.0.0.1 -p 54329 -U postgres --if-exists "$DBNAME"
"$PG/createdb.exe" -h 127.0.0.1 -p 54329 -U postgres "$DBNAME" || exit 1

cd "$HERE/$NN/src"
export DATABASE_URL="$DB" TOKEN_SECRET=http-steps-secret-0123456789 PORT=$PORT
export SEED_ADMIN_EMAIL=admina@test.local SEED_ADMIN_PASSWORD=AdminPass123 SEED_ADMIN_REGION=a
# ts-node с проверкой типов падает на ошибках tsc, поэтому запускается скомпилированный dist (seed сам применяет миграции).
node dist/scripts/seed.js > "$HERE/$NN.seed.log" 2>&1
echo "seed exit=$?"
node dist/main.js > "$HERE/$NN.server.log" 2>&1 &
up=0
for i in $(seq 1 30); do
  curl -s -o /dev/null "http://127.0.0.1:$PORT/health" && { up=1; break; }
  sleep 1
done
echo "step $NN sha $SHA port $PORT up=$up"
cd "$HERE"
if [ $up = 1 ]; then
  STEP=$NN BASE="http://127.0.0.1:$PORT" DB_URL="$DB" OUT="$HERE/$NN.result.json" HTTP_LOG="$HERE/$NN.http-log.json" \
  SERVICE_LOG="$HERE/$NN.server.log" COMMIT="$SHA" \
  STARTUP_FIXES="$(node startup.mjs $NN fixes)" STARTUP_NOTES="$(node startup.mjs $NN notes)" node scenarios-step.mjs
fi
PID=$(netstat -ano | grep "[:.]$PORT .*LISTENING" | awk '{print $NF}' | head -1)
[ -n "${PID:-}" ] && taskkill //PID "$PID" //F
sleep 1
netstat -ano | grep ":$PORT .*LISTENING" || echo "port $PORT free"
