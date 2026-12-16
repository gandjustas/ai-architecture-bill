#!/bin/bash
# Прогон одного шага: bash run-step.sh NN
set -u
N=$1
ROOT=/d/Projects/sber-arch-conf-2026/experiment
RUN=sonnet-high-free
HS=$ROOT/http-steps/$RUN
SRC=$HS/$N/src
PORT=$((5580 + 10#$N))
DB=hs_sonnet_high_free_$N
PG="/c/Program Files/PostgreSQL/18/bin"
SHA=$(git -C $ROOT/runs/$RUN log --format=%H --grep "^step $N$" -1)
cd $SRC || exit 1
h=$(cat package.json package-lock.json 2>/dev/null | sha1sum | cut -c1-12)
if [ ! -e node_modules ]; then
  cmd //c "mklink /J $(cygpath -w $SRC)\\node_modules $(cygpath -w $ROOT/build-steps/_nm/$h/node_modules)" >/dev/null || exit 1
fi
npm run build > $HS/$N.build.log 2>&1; echo "build rc=$?"
"$PG/dropdb" -h 127.0.0.1 -p 54329 -U postgres --if-exists $DB
"$PG/createdb" -h 127.0.0.1 -p 54329 -U postgres $DB || exit 1
PORT=$PORT DATABASE_URL=postgres://postgres@127.0.0.1:54329/$DB JWT_SECRET=http-steps-secret-0123456789abcdef \
  PUBLIC_BASE_URL=http://127.0.0.1:$PORT ADMIN_EMAIL=admina@test.local ADMIN_PASSWORD=AdminPass123 ADMIN_REGION=region-a \
  node dist/server.js > $HS/$N.server.log 2>&1 &
up=0
for i in $(seq 1 30); do
  if curl -s -o /dev/null http://127.0.0.1:$PORT/health; then up=1; break; fi
  sleep 1
done
echo "up=$up"
if [ $up = 1 ]; then
  STEP=$N BASE_URL=http://127.0.0.1:$PORT DB_NAME=$DB COMMIT=${SHA:0:7} OUT=$HS/$N.result.json node $HS/scenarios-step.mjs > $HS/$N.scenarios.log 2>&1
  grep -v " pass " $HS/$N.scenarios.log
fi
for pid in $(netstat -ano | grep "LISTENING" | grep ":$PORT " | awk '{print $NF}' | sort -u); do taskkill //PID $pid //F; done
cmd //c rmdir "$(cygpath -w $SRC)\\node_modules"
