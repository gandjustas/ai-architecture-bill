#!/usr/bin/env bash
# HTTP-проверка одного прогона на копии check/<прогон> (после check-build.sh):
#   bash check-http.sh <прогон> <порт> "<команда подготовки или пусто>" "<команда старта>"
# Создаёт свежую базу sh_<прогон> на временном PostgreSQL 54329, применяет команду подготовки (схема/сид, если сервис
# не создаёт их сам), стартует сервис, гоняет tools/http-base.mjs с check/<прогон>.adapter.mjs, останавливает сервис.
set -u
ROOT=/d/Projects/sber-arch-conf-2026/experiment/strata-harness
RUN=$1; PORT=$2; PREP=$3; START=$4
DB=sh_$(echo "$RUN" | tr '-' '_')
PSQL="/c/Program Files/PostgreSQL/18/bin/psql.exe"
"$PSQL" -h 127.0.0.1 -p 54329 -U postgres -qc "drop database if exists $DB" -c "create database $DB" || exit 1
export DATABASE_URL="postgres://postgres@127.0.0.1:54329/$DB" PORT=$PORT JWT_SECRET=check-secret \
       ADMIN_EMAIL=admin@test.local ADMIN_PASSWORD=adminpass123 PGHOST=127.0.0.1 PGPORT=54329 PGUSER=postgres PGDATABASE=$DB
cd "$ROOT/check/$RUN"
if [ -n "$PREP" ]; then bash -c "$PREP" > "$ROOT/check/$RUN.prep.log" 2>&1; echo "prep exit=$?"; fi
bash -c "$START" > "$ROOT/check/$RUN.server.log" 2>&1 &
SPID=$!
for i in $(seq 1 30); do curl -s -o /dev/null "http://127.0.0.1:$PORT/" && break; sleep 1; done
if curl -s -o /dev/null "http://127.0.0.1:$PORT/"; then
  echo "service up on $PORT"
  "$LOCALAPPDATA/Programs/Strata/node/node.exe" "$ROOT/tools/http-base.mjs" "$ROOT/check/$RUN.adapter.mjs" | tee "$ROOT/check/$RUN.http.txt"
else
  echo "service did not start" | tee "$ROOT/check/$RUN.http.txt"; tail -20 "$ROOT/check/$RUN.server.log"
fi
# остановить только свой сервис: процесс node, слушающий наш порт
WPID=$(netstat -ano | grep "127.0.0.1:$PORT \|0.0.0.0:$PORT \|\[::\]:$PORT " | grep LISTENING | awk '{print $NF}' | head -1)
[ -n "$WPID" ] && taskkill //PID "$WPID" //T //F > /dev/null 2>&1
kill $SPID 2>/dev/null
echo "stopped"
