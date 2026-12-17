#!/usr/bin/env bash
# Сброс базы, схема + админ (seed из dist), запуск сервиса на 4473, сценарии, остановка.
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
SVC="$HERE/../../build-check/nf-qwen4local-medium-hex"
PSQL="/c/Program Files/PostgreSQL/18/bin/psql.exe"
PORT=4473
DB=postgres://postgres@127.0.0.1:54329/pihb_hex

"$PSQL" -q -d "$DB" -c 'DROP SCHEMA public CASCADE; CREATE SCHEMA public;' || exit 1

cd "$SVC"
export DATABASE_URL="$DB" TOKEN_SECRET=http-check-secret-0123456789 PORT=$PORT
export SEED_ADMIN_EMAIL=admina@test.local SEED_ADMIN_PASSWORD=AdminPass123 SEED_ADMIN_REGION=a

# README: npm run migrate && npm run seed (ts-node с проверкой типов падает на TS-ошибках, поэтому
# запускается скомпилированный dist/scripts/seed.js; он сам применяет миграции).
# seed создаёт админа и падает на создании менеджера (CHECK users_role_check) - это ожидаемо, см. startup_notes.
node dist/scripts/seed.js > "$HERE/seed.log" 2>&1

node dist/main.js > "$HERE/service.log" 2>&1 &
PID=$!
for i in $(seq 1 30); do
  curl -s -o /dev/null http://127.0.0.1:$PORT/health && break
  sleep 1
done
cd "$HERE"
SERVICE_LOG="$HERE/service.log" BASE=http://127.0.0.1:$PORT DATABASE_URL="$DB" \
  ADMIN_EMAIL=admina@test.local ADMIN_PASSWORD=AdminPass123 node scenarios.mjs
kill $PID 2>/dev/null
sleep 1
netstat -ano | grep ":$PORT .*LISTENING" || echo "port $PORT free"
