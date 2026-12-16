#!/bin/bash
# Usage: run-step.sh NN   — builds, starts and checks one step of sol-medium-hex, then stops its server.
NN=$1
ROOT=/d/Projects/sber-arch-conf-2026/experiment
RUN=sol-medium-hex
HS=$ROOT/http-steps/$RUN
SRC=$HS/$NN/src
PORT=$((5420 + 10#$NN))
DB=hs_sol_medium_hex_$NN
PG="/c/Program Files/PostgreSQL/18/bin"
export DATABASE_URL=postgres://postgres@127.0.0.1:54329/$DB
SHA=$(git -C $ROOT/runs/$RUN log --format=%H --grep "^step $NN$" -1)

cd $SRC || exit 1
h=$(cat package.json package-lock.json 2>/dev/null | sha1sum | cut -c1-12)
NM=$ROOT/build-steps/_nm/$h/node_modules
if [ ! -e node_modules ]; then
  cmd //c "mklink /J $(cygpath -w $SRC)\\node_modules $(cygpath -w $NM)" > /dev/null || { echo "JUNCTION FAILED"; exit 1; }
fi
npm run build > $HS/$NN.build.log 2>&1 || { echo "BUILD FAILED"; tail -20 $HS/$NN.build.log; exit 2; }

"$PG/dropdb" -h 127.0.0.1 -p 54329 -U postgres --if-exists $DB
"$PG/createdb" -h 127.0.0.1 -p 54329 -U postgres $DB || exit 3
MIGS=""
for m in migrations/*.sql; do
  "$PG/psql" -h 127.0.0.1 -p 54329 -U postgres -d $DB -v ON_ERROR_STOP=1 -q -f $m > $HS/$NN.migrate.log 2>&1 || { echo "MIGRATION FAILED $m"; cat $HS/$NN.migrate.log; exit 4; }
  MIGS="$MIGS $(basename $m .sql | cut -c1-3)"
done

PORT=$PORT node dist/main.js > $HS/$NN.server.log 2>&1 &
for i in $(seq 1 40); do
  curl -s -o /dev/null http://127.0.0.1:$PORT/products && break
  sleep 0.5
done
curl -s -o /dev/null -w "probe /products -> %{http_code}\n" http://127.0.0.1:$PORT/products

STEP=$NN BASE_URL=http://127.0.0.1:$PORT SERVICE_DIR=$(cygpath -m $SRC) OUT=$(cygpath -m $HS/$NN.result.json) COMMIT=${SHA:0:7} \
STARTUP_NOTES="Коммит ${SHA:0:7} распакован в http-steps/$RUN/$NN/src, node_modules подключены junction из build-steps/_nm/$h, npm run build (tsc) без ошибок. По README на пустую базу $DB через psql (-v ON_ERROR_STOP=1) применены миграции:$MIGS; запуск node dist/main.js с DATABASE_URL и PORT=$PORT. Правок кода не понадобилось." \
node $HS/scenarios-step.mjs | tail -3

PID=$(netstat -ano | grep "LISTENING" | grep ":$PORT " | awk '{print $NF}' | head -1)
if [ -n "$PID" ]; then taskkill //PID $PID //F > /dev/null && echo "server $PID stopped"; fi
cmd //c "rmdir $(cygpath -w $SRC)\\node_modules" && echo "junction removed"
