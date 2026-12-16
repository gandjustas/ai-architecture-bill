#!/bin/bash
# Usage: run-step.sh NN   — builds, starts, runs scenarios, stops one step of astra-medium-simple.
NN=$1
ROOT=/d/Projects/sber-arch-conf-2026/experiment
RUN=astra-medium-simple
HS=$ROOT/http-steps/$RUN
SRC=$HS/$NN/src
PORT=$((5320 + 10#$NN))
DB=hs_astra_medium_simple_$NN
PG="/c/Program Files/PostgreSQL/18/bin"
SHA=$(cat $HS/$NN/sha)
H=$(cat $HS/$NN/h)

cd $SRC || exit 1
if [ ! -e node_modules ]; then
  cmd //c "mklink /J $(cygpath -w $SRC)\\node_modules $(cygpath -w $ROOT/build-steps/_nm/$H/node_modules)" > /dev/null || exit 1
fi
npm run build > $HS/$NN/build.log 2>&1; echo "build rc=$?"
"$PG/dropdb" -h 127.0.0.1 -p 54329 -U postgres --if-exists $DB
"$PG/createdb" -h 127.0.0.1 -p 54329 -U postgres $DB || exit 1
"$PG/psql" postgres://postgres@127.0.0.1:54329/$DB -v ON_ERROR_STOP=1 -q -f schema.sql > $HS/$NN/schema.log 2>&1; echo "schema rc=$?"

DATABASE_URL=postgres://postgres@127.0.0.1:54329/$DB PORT=$PORT node dist/server.js > $HS/$NN.server.log 2>&1 &
for i in $(seq 1 30); do
  curl -s -o /dev/null http://127.0.0.1:$PORT/products && break
  sleep 0.5
done
curl -s -o /dev/null -w "products http=%{http_code}\n" http://127.0.0.1:$PORT/products

STEP=$NN BASE_URL=http://127.0.0.1:$PORT DB_NAME=$DB OUT=$(cygpath -m $HS/$NN.result.json) COMMIT=${SHA:0:7} \
  SERVER_LOG=$(cygpath -m $HS/$NN.server.log) node $(cygpath -m $HS/scenarios-step.mjs) > $HS/$NN/scenarios.out 2>&1
tail -1 $HS/$NN/scenarios.out

PID=$(netstat -ano | grep -E "[:.]$PORT\s" | grep LISTENING | awk '{print $NF}' | sort -u | head -1)
if [ -n "$PID" ]; then taskkill //PID $PID //F > /dev/null && echo "stopped pid $PID"; fi
cd $HS
cmd //c "rmdir $(cygpath -w $SRC)\\node_modules" && echo "junction removed"
