#!/usr/bin/env bash
# Usage: run-step.sh NN   — build, start, run scenarios, stop for one step of astra-medium-hex
set -u
NN=$1
ROOT=/d/Projects/sber-arch-conf-2026/experiment
RUN=astra-medium-hex
HS=$ROOT/http-steps/$RUN
SRC=$HS/$NN/src
PORT=$((5360 + 10#$NN))
DB=hs_astra_medium_hex_$NN
PG="/c/Program Files/PostgreSQL/18/bin"
SHA=$(git -C $ROOT/runs/$RUN log --format=%H --grep "^step $NN$" -1)

H=$(cd $SRC && cat package.json package-lock.json 2>/dev/null | sha1sum | cut -c1-12)
NM=$ROOT/build-steps/_nm/$H/node_modules
if [ ! -e $SRC/node_modules ]; then
  cmd //c "mklink /J $(cygpath -w $SRC)\\node_modules $(cygpath -w $NM)" >/dev/null
fi
(cd $SRC && npm run build) > $HS/$NN.build.log 2>&1
echo "build rc=$?"

"$PG/dropdb" -h 127.0.0.1 -p 54329 -U postgres --if-exists $DB
"$PG/createdb" -h 127.0.0.1 -p 54329 -U postgres $DB
: > $HS/$NN.schema.log
for f in $(ls $SRC/db/*.sql | sort); do
  "$PG/psql" -h 127.0.0.1 -p 54329 -U postgres -d $DB -v ON_ERROR_STOP=1 -f $f >> $HS/$NN.schema.log 2>&1
  echo "schema $(basename $f) rc=$?"
done

(cd $SRC && DATABASE_URL=postgres://postgres@127.0.0.1:54329/$DB PORT=$PORT node dist/main.js > $HS/$NN.server.log 2>&1 &)
for i in $(seq 1 30); do
  curl -s -o /dev/null http://127.0.0.1:$PORT/catalog && break
  sleep 0.5
done
echo "catalog: $(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:$PORT/catalog)"

MIGS=$(ls $SRC/db/*.sql | xargs -n1 basename | tr '\n' ' ')
COMMIT=${SHA:0:7} STARTUP_FIXES='[]' \
STARTUP_NOTES="Копия коммита в http-steps/$RUN/$NN/src, node_modules — junction на build-steps/_nm/$H, npm run build (tsc) без ошибок. Схема: psql -f по порядку на пустой базе $DB: $MIGS— без ошибок и правок. Запуск: node dist/main.js с DATABASE_URL и PORT=$PORT, без правок кода. Сверх README: товары P1-P4 (и U1 с шага 03) добавлены INSERT в products (операции создания товара в API нет); роли назначены UPDATE users SET role=... (как в README; с шага 09 вместе с region)." \
node $HS/scenarios-step.mjs $NN http://127.0.0.1:$PORT $DB $HS/$NN.result.json > $HS/$NN.scenarios.log 2>&1
tail -1 $HS/$NN.scenarios.log

PID=$(netstat -ano | grep "LISTENING" | grep -E "[:.]$PORT\s" | awk '{print $NF}' | sort -u | head -1)
if [ -n "$PID" ]; then taskkill //PID $PID //F >/dev/null && echo "stopped pid $PID"; fi
cmd //c "rmdir $(cygpath -w $SRC)\\node_modules" && echo "junction removed"
