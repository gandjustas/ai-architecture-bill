#!/usr/bin/env bash
# Usage: run-step.sh NN   (build + fresh db + migrate + start + scenarios + stop) for run opus-high-free
set -u
NN=$1
RUN=opus-high-free
PORTBASE=5460
ROOT=/d/Projects/sber-arch-conf-2026/experiment
WROOT='D:\Projects\sber-arch-conf-2026\experiment'
HS=$ROOT/http-steps/$RUN
SRC=$HS/$NN/src
PORT=$((PORTBASE + 10#$NN))
DB=hs_opus_high_free_$NN
PGBIN="/c/Program Files/PostgreSQL/18/bin"
sha=$(git -C $ROOT/runs/$RUN log --format=%H --grep "^step $NN$" -1)

cd "$SRC" || exit 1
h=$(cat package.json package-lock.json 2>/dev/null | sha1sum | cut -c1-12)
if [ ! -e node_modules ]; then
  cmd //c "mklink /J $WROOT\\http-steps\\$RUN\\$NN\\src\\node_modules $WROOT\\build-steps\\_nm\\$h\\node_modules" >/dev/null || exit 1
fi
npm run build > $HS/$NN.build.log 2>&1 || { echo "BUILD FAILED"; tail -20 $HS/$NN.build.log; exit 2; }

"$PGBIN/dropdb" -h 127.0.0.1 -p 54329 -U postgres --if-exists $DB
"$PGBIN/createdb" -h 127.0.0.1 -p 54329 -U postgres $DB || exit 3

export PORT DATABASE_URL="postgres://postgres@127.0.0.1:54329/$DB" JWT_SECRET="http-steps-secret-0123456789abcdef0123456789" \
  BCRYPT_ROUNDS=4 PUBLIC_BASE_URL="http://127.0.0.1:$PORT" NODE_ENV=development
node dist/scripts/migrate.js > $HS/$NN.migrate.log 2>&1 || { echo "MIGRATE FAILED"; tail -20 $HS/$NN.migrate.log; exit 4; }

node dist/server.js > $HS/$NN.server.log 2>&1 &
for i in $(seq 1 40); do
  curl -s -o /dev/null "http://127.0.0.1:$PORT/api/products" && break
  sleep 0.5
done
if ! curl -s -o /dev/null "http://127.0.0.1:$PORT/api/products"; then echo "SERVER DID NOT START"; tail -20 $HS/$NN.server.log; fi

node $HS/scenarios-step.mjs $NN "http://127.0.0.1:$PORT" $DB "D:/Projects/sber-arch-conf-2026/experiment/http-steps/$RUN/$NN.result.json" "D:/Projects/sber-arch-conf-2026/experiment/http-steps/$RUN/$NN/src" ${sha:0:7}

pid=$(netstat -ano | grep -E "[:.]$PORT\s.*LISTENING" | awk '{print $NF}' | sort -u | head -1)
if [ -n "$pid" ]; then taskkill //PID $pid //F >/dev/null && echo "stopped pid $pid (port $PORT)"; fi
