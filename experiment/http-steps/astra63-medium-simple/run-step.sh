#!/bin/bash
# usage: run-step.sh NN
N=$1
ROOT=/d/Projects/sber-arch-conf-2026/experiment
HS=$ROOT/http-steps/astra63-medium-simple
PGB="/c/Program Files/PostgreSQL/18/bin"
PORT=$((5700+10#$N))
DB=hs_astra63_medium_simple_$N
SRC=$HS/$N/src
SHA=$(git -C $ROOT/runs/astra63-medium-simple log --format=%h --grep "^step $N$" -1)
h=$(cat $SRC/package.json $SRC/package-lock.json 2>/dev/null | sha1sum | cut -c1-12)
NM=$ROOT/build-steps/_nm/$h/node_modules
WSRC=$(cygpath -w $SRC); WNM=$(cygpath -w $NM)
[ -e $SRC/node_modules ] || cmd //c "mklink /J $WSRC\\node_modules $WNM" >/dev/null
"$PGB/dropdb" -h 127.0.0.1 -p 54329 -U postgres --if-exists $DB
"$PGB/createdb" -h 127.0.0.1 -p 54329 -U postgres $DB
export DATABASE_URL=postgres://postgres@127.0.0.1:54329/$DB
"$PGB/psql" "$DATABASE_URL" -v ON_ERROR_STOP=1 -q -f $SRC/schema.sql > $HS/$N.schema.log 2>&1 || echo "SCHEMA FAILED"
cd $SRC
PORT=$PORT npm start > $HS/$N.server.log 2>&1 &
for i in $(seq 1 40); do curl -s -o /dev/null http://127.0.0.1:$PORT/products && break; sleep 1; done
curl -s -o /dev/null -w "products %{http_code}\n" http://127.0.0.1:$PORT/products
cd $HS
BASE_URL=http://127.0.0.1:$PORT STEP=$N OUT=$(cygpath -m $HS)/$N.result.json COMMIT=$SHA \
 STARTUP_NOTES="Схема применена по README на пустой базе (psql -f schema.sql), запуск npm start (tsx server.ts), PORT=$PORT, DATABASE_URL; скрипта build в package.json нет, правок кода не было. Товары сценариев и роли сотрудников добавлены через psql (в API нет создания товаров и назначения ролей)." \
 node scenarios-step.mjs
PID=$(netstat -ano | grep ":$PORT " | grep LISTENING | awk '{print $5}' | head -1)
[ -n "$PID" ] && cmd //c "taskkill /PID $PID /F /T" >/dev/null
cmd //c "rmdir $WSRC\\node_modules"
