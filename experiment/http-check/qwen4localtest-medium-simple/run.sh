#!/usr/bin/env bash
# Прогон HTTP-сценариев S01-S34: сброс базы, запуск сервиса, сценарии, остановка сервиса.
# Запуск: bash run.sh   (PostgreSQL должен работать на 127.0.0.1:54329)
set -u

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SERVICE_DIR="$(cd "$HERE/../../build-check/qwen4localtest-medium-simple" && pwd)"
PSQL="/c/Program Files/PostgreSQL/18/bin/psql.exe"
DB=pih_qwen4localtest_medium_simple
PORT=4461

export DATABASE_URL="postgres://postgres@127.0.0.1:54329/$DB"
export PORT
export BASE_URL="http://127.0.0.1:$PORT"

# 1. сброс базы (схему создаёт сам сервис при старте)
"$PSQL" -h 127.0.0.1 -p 54329 -U postgres -d "$DB" -q -v ON_ERROR_STOP=1 \
  -c "DROP SCHEMA public CASCADE; CREATE SCHEMA public;" || { echo "не удалось сбросить базу"; exit 1; }

# 2. запуск сервиса
cd "$SERVICE_DIR" || exit 1
node dist/src/index.js > "$HERE/service.log" 2>&1 &
SVC_PID=$!
cleanup() { kill "$SVC_PID" 2>/dev/null; wait "$SVC_PID" 2>/dev/null; }
trap cleanup EXIT

ready=0
for i in $(seq 1 60); do
  if ! kill -0 "$SVC_PID" 2>/dev/null; then echo "сервис завершился при старте:"; cat "$HERE/service.log"; exit 1; fi
  if curl -s -o /dev/null "$BASE_URL/api/products"; then ready=1; break; fi
  sleep 0.5
done
[ "$ready" = 1 ] || { echo "сервис не поднялся"; cat "$HERE/service.log"; exit 1; }
echo "сервис запущен, pid $SVC_PID"

# 3. сценарии
node "$HERE/scenarios.mjs"
RC=$?

# 4. остановка сервиса (trap cleanup)
exit $RC
