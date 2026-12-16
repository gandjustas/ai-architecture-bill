#!/usr/bin/env bash
# HTTP-проверка каждого коммита серии общим скриптом с адаптером:
#   bash series-http2.sh <имя серии> <адаптер: simple|free|hex> [первый] [последний] [папка результатов, по умолчанию http-check]
# Для коммита NN: свежая база sh_<адаптер>_NN, сервер из build-check/NN (node dist/index.js; схему сервис применяет при старте),
# сценарии tools/series-scenarios2.mjs. PREP (необязательно): команда подготовки базы в build-check/NN, например применение схемы из README. Если в build-check/NN лежит startup-fix.txt (исправление ошибки запуска в копии),
# его текст попадает в startup_fixes результата. PostgreSQL 127.0.0.1:54329 должен быть запущен.
# PORTBASE (по умолчанию 4700): порт сервера = PORTBASE+шаг. ENTRY (по умолчанию dist/index.js): точка входа сервера.
# DBPREFIX (по умолчанию имя адаптера): база sh_<DBPREFIX>_NN.
set -u
EXP=/d/Projects/sber-arch-conf-2026/experiment
NAME=$1; AD=$2; FIRST=${3:-0}; LAST=${4:-10}; SUB=${5:-http-check}
S=$EXP/strata-harness/series/$NAME
OUT=$S/$SUB; mkdir -p "$OUT"
PG="/c/Program Files/PostgreSQL/18/bin"
for i in $(seq $FIRST $LAST); do
  nn=$(printf '%02d' $i); port=$((${PORTBASE:-4700}+i)); db=sh_${DBPREFIX:-$AD}_$nn
  d=$S/build-check/$nn
  ENT=${ENTRY:-dist/index.js}; [ -f "$d/$ENT" ] || { echo "step $nn: no $ENT"; continue; }
  "$PG/dropdb" --if-exists -h 127.0.0.1 -p 54329 -U postgres $db 2>/dev/null; "$PG/createdb" -h 127.0.0.1 -p 54329 -U postgres $db
  ( cd "$d"
    if [ -n "${PREP:-}" ]; then DATABASE_URL=postgres://postgres@127.0.0.1:54329/$db bash -c "$PREP" > "$OUT/$nn.prep.log" 2>&1; fi
    AUTH_SECRET=check-secret DATABASE_URL=postgres://postgres@127.0.0.1:54329/$db PORT=$port JWT_SECRET=check-secret node "$ENT" > "$OUT/$nn.server.log" 2>&1 & )
  up=0; for t in $(seq 1 60); do curl -s -o /dev/null "http://127.0.0.1:$port/" && { up=1; break; }; sleep 0.5; done
  fix=""; [ -f "$d/startup-fix.txt" ] && fix=$(cat "$d/startup-fix.txt")
  if [ $up = 1 ]; then
    RUN_NAME=$NAME STARTUP_FIXES="$fix" node "$EXP/strata-harness/tools/series-scenarios2.mjs" "$EXP/strata-harness/tools/adapters/$AD.mjs" "http://127.0.0.1:$port" $db $nn "$OUT/$nn.result.json"
  else
    echo "step $nn: server did not start"; printf '{"run":"%s","step":"%s","started":false,"startup_notes":"%s"}\n' "$NAME" "$nn" "server did not start, see $nn.server.log" > "$OUT/$nn.result.json"
  fi
  pid=$(netstat -ano | grep -E "127.0.0.1:$port |0.0.0.0:$port |\[::\]:$port " | grep LISTENING | awk '{print $5}' | head -1)
  [ -n "$pid" ] && taskkill //PID $pid //F > /dev/null
done
