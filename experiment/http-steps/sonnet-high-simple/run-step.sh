#!/bin/bash
# usage: run-step.sh NN   (portbase 5560)
n=$1
ROOT=/d/Projects/sber-arch-conf-2026/experiment
R=sonnet-high-simple
D=$ROOT/http-steps/$R
PG="/c/Program Files/PostgreSQL/18/bin"
port=$((5560 + 10#$n))
db=hs_sonnet_high_simple_$n
sha=$(git -C $ROOT/runs/$R log --format=%H --grep "^step $n$" -1)
src=$D/$n/src
cd $src || exit 1
h=$(cat package.json package-lock.json 2>/dev/null | sha1sum | cut -c1-12)
nm=$ROOT/build-steps/_nm/$h/node_modules
[ -e node_modules ] || cmd //c "mklink /J $(cygpath -w $src)\\node_modules $(cygpath -w $nm)" >/dev/null
npm run build > $D/$n.build.log 2>&1; echo "build rc=$?"
"$PG/dropdb" -h 127.0.0.1 -p 54329 -U postgres --if-exists $db
"$PG/createdb" -h 127.0.0.1 -p 54329 -U postgres $db
"$PG/psql" -h 127.0.0.1 -p 54329 -U postgres -d $db -v ON_ERROR_STOP=1 -f schema.sql > $D/$n.schema.log 2>&1; echo "schema rc=$?"
DATABASE_URL=postgres://postgres@127.0.0.1:54329/$db PORT=$port JWT_SECRET=hs-test-secret \
ADMIN_EMAIL=admin-a@test.local ADMIN_PASSWORD=admin-a-pass ADMIN_REGION=RegionA \
  node dist/index.js > $D/$n.server.log 2>&1 &
for i in $(seq 1 40); do curl -s -o /dev/null http://127.0.0.1:$port/products && break; sleep 0.5; done
STEP=$n BASE_URL=http://127.0.0.1:$port DB_NAME=$db OUT=$D/$n.result.json COMMIT=${sha:0:7} node $D/scenarios-step.mjs > $D/$n.scenarios.log 2>&1
echo "scenarios rc=$?"; grep -v " pass\| not_in_scope" $D/$n.scenarios.log
pid=$(netstat -ano | grep "LISTENING" | grep ":$port " | awk '{print $NF}' | head -1)
[ -n "$pid" ] && taskkill //PID $pid //F >/dev/null && echo "killed $pid"
cmd //c rmdir "$(cygpath -w $src)\\node_modules"
