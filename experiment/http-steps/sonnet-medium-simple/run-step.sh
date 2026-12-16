#!/bin/bash
# usage: run-step.sh NN   (portbase 5620)
NN=$1
ROOT=/d/Projects/sber-arch-conf-2026/experiment
R=sonnet-medium-simple
HS=$ROOT/http-steps/$R
SRC=$HS/$NN/src
PORT=$((5620 + 10#$NN))
DB=hs_sonnet_medium_simple_$NN
PG="/c/Program Files/PostgreSQL/18/bin"
export PGHOST=127.0.0.1 PGPORT=54329 PGUSER=postgres
sha=$(git -C $ROOT/runs/$R log --format=%H --grep "^step $NN$" -1)
h=$(cd $SRC; cat package.json package-lock.json 2>/dev/null | sha1sum | cut -c1-12)
[ -e $SRC/node_modules ] || cmd //c "mklink /J $(cygpath -w $SRC)\\node_modules $(cygpath -w $ROOT/build-steps/_nm/$h/node_modules)" >/dev/null
(cd $SRC && npm run build > $HS/$NN/build.log 2>&1); echo "build rc=$?"
"$PG/dropdb" --if-exists $DB; "$PG/createdb" $DB && "$PG/psql" -q -v ON_ERROR_STOP=1 -d $DB -f $SRC/schema.sql; echo "schema rc=$?"
(cd $SRC && DATABASE_URL=postgres://postgres@127.0.0.1:54329/$DB JWT_SECRET=test-secret ADMIN_EMAIL=adminA@test.local PORT=$PORT node dist/index.js > $HS/$NN.server.log 2>&1 &)
up=0
for i in $(seq 1 30); do curl -s -o /dev/null http://127.0.0.1:$PORT/products && { up=1; break; }; sleep 0.5; done
echo "up=$up"
STEP=$NN BASE_URL=http://127.0.0.1:$PORT DB_NAME=$DB OUT=$HS/$NN.result.json COMMIT=${sha:0:7} STARTED=$up node $HS/scenarios-step.mjs > $HS/$NN.scenarios.log 2>&1
tail -1 $HS/$NN.scenarios.log
grep -E " (fail|blocked)" $HS/$NN.scenarios.log
pid=$(netstat -ano | grep "LISTENING" | grep ":$PORT " | awk '{print $NF}' | head -1)
[ -n "$pid" ] && taskkill //PID $pid //F >/dev/null && echo "killed $pid"
cmd //c rmdir "$(cygpath -w $SRC)\\node_modules"
