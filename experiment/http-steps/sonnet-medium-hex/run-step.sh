#!/usr/bin/env bash
# Прогон одного шага: bash run-step.sh NN   (portbase 5660)
set -u
n=$1
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../.." && pwd)
PG="/c/Program Files/PostgreSQL/18/bin"
port=$((5660 + 10#$n))
db=hs_sonnet_medium_hex_$n
sha=$(git -C "$root/runs/sonnet-medium-hex" log --format=%H --grep "^step $n$" -1)
"$PG/dropdb" -h 127.0.0.1 -p 54329 -U postgres --if-exists "$db"
"$PG/createdb" -h 127.0.0.1 -p 54329 -U postgres "$db" || exit 1
cd "$here/$n/src"
PORT=$port DATABASE_URL=postgres://postgres@127.0.0.1:54329/$db JWT_SECRET=hs-test-secret \
  ADMIN_EMAIL=admina@example.com ADMIN_PASSWORD=adminpass123 ADMIN_REGION=region-a \
  node dist/main/server.js > "$here/$n.server.log" 2>&1 &
for i in $(seq 1 40); do curl -s -o /dev/null "http://127.0.0.1:$port/products" && break; sleep 0.5; done
cd "$here"
STEP=$n COMMIT=${sha:0:7} BASE_URL=http://127.0.0.1:$port CHECK_DB_URL=postgres://postgres@127.0.0.1:54329/$db \
  OUT="$here/$n.result.json" node scenarios-step.mjs
pid=$(netstat -ano | grep -E "[:.]$port +.*LISTENING" | awk '{print $NF}' | head -1)
if [ -n "$pid" ]; then taskkill //PID "$pid" //F >/dev/null && echo "stopped pid $pid (port $port)"; else echo "no listener on $port"; fi
