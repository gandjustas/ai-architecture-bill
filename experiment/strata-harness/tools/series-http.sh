#!/usr/bin/env bash
# HTTP-проверка каждого коммита серии: bash series-http.sh <имя серии> [первый] [последний]
# Для коммита NN: свежая база sh_series_NN, сервер из build-check/NN (node dist/index.js, схема создаётся при старте),
# сценарии tools/series-scenarios.mjs, итог http-check/NN.result.json. PostgreSQL 127.0.0.1:54329 должен быть запущен.
set -u
EXP=/d/Projects/sber-arch-conf-2026/experiment
NAME=$1; FIRST=${2:-0}; LAST=${3:-10}
S=$EXP/strata-harness/series/$NAME
OUT=$S/http-check; mkdir -p "$OUT"
PG="/c/Program Files/PostgreSQL/18/bin"
for i in $(seq $FIRST $LAST); do
  nn=$(printf '%02d' $i); port=$((4600+i)); db=sh_series_$nn
  d=$S/build-check/$nn
  [ -f "$d/dist/index.js" ] || { echo "step $nn: no dist"; continue; }
  "$PG/dropdb" --if-exists -h 127.0.0.1 -p 54329 -U postgres $db; "$PG/createdb" -h 127.0.0.1 -p 54329 -U postgres $db
  ( cd "$d"
    DATABASE_URL=postgres://postgres@127.0.0.1:54329/$db PORT=$port JWT_SECRET=check-secret node dist/index.js > "$OUT/$nn.server.log" 2>&1 &
    echo $! > "$OUT/$nn.pid" )
  for t in $(seq 1 60); do curl -s -o /dev/null "http://127.0.0.1:$port/products" && break; sleep 0.5; done
  node "$EXP/strata-harness/tools/series-scenarios.mjs" "http://127.0.0.1:$port" $db $nn "$OUT/$nn.result.json"
  pid=$(netstat -ano | grep -E "127.0.0.1:$port |0.0.0.0:$port |\[::\]:$port " | grep LISTENING | awk '{print $5}' | head -1)
  [ -n "$pid" ] && taskkill //PID $pid //F > /dev/null
  rm -f "$OUT/$nn.pid"
done
