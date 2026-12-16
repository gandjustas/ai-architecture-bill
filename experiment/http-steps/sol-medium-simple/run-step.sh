#!/bin/bash
# run-step.sh NN  — сборка, база, запуск, сценарии, остановка для одного шага
set -u
NN=$1
ROOT=/d/Projects/sber-arch-conf-2026/experiment
RUN=sol-medium-simple
HS=$ROOT/http-steps/$RUN
SRC=$HS/$NN/src
PG="/c/Program Files/PostgreSQL/18/bin"
DB=hs_sol_medium_simple_$NN
PORT=$((5380 + 10#$NN))
sha=$(git -C $ROOT/runs/$RUN log --format=%h --abbrev=7 --grep "^step $NN$" -1)
fixes='[]'; started=true; notes=""
cd $SRC
h=$(cat package.json package-lock.json 2>/dev/null | sha1sum | cut -c1-12)
NM=$ROOT/build-steps/_nm/$h
if [ ! -d node_modules ]; then
  cmd //c "mklink /J $(cygpath -w $SRC)\\node_modules $(cygpath -w $NM/node_modules)" >/dev/null
fi
npm run build > $HS/$NN.build.log 2>&1; b=$?
echo "build exit $b"
"$PG/dropdb" -h 127.0.0.1 -p 54329 -U postgres --if-exists $DB
"$PG/createdb" -h 127.0.0.1 -p 54329 -U postgres $DB
URL=postgres://postgres@127.0.0.1:54329/$DB
if ! "$PG/psql" "$URL" -v ON_ERROR_STOP=1 -q -f schema.sql > $HS/$NN.schema.log 2>&1; then
  e=$(grep -m1 ERROR $HS/$NN.schema.log)
  echo "schema failed: $e"
  if grep -q 'orders_delivery_address_check' $HS/$NN.schema.log; then
    sed -i 's/CONSTRAINT orders_delivery_address_check/CONSTRAINT orders_delivery_pair_check/' schema.sql
    if "$PG/psql" "$URL" -v ON_ERROR_STOP=1 -q -f schema.sql >> $HS/$NN.schema.log 2>&1; then
      fixes=$(node -e 'console.log(JSON.stringify([process.argv[1]]))' "schema.sql (README: psql -f schema.sql) не применяется к пустой базе: $e — именованное ограничение таблицы orders совпало с автоименем CHECK у столбца delivery_address, транзакция откатывается. В копии $NN/src/schema.sql переименовано одно ограничение: orders_delivery_address_check -> orders_delivery_pair_check (1 строка).")
    else started=false; notes="схема не применилась: $(grep ERROR $HS/$NN.schema.log | tail -1)"; fi
  else started=false; notes="схема не применилась: $e"; fi
fi
if [ $b -ne 0 ]; then started=false; notes="сборка упала, см. $NN.build.log"; fi
if [ $started = true ]; then
  DATABASE_URL=$URL PORT=$PORT node dist/server.js > $HS/$NN.server.log 2>&1 &
  for i in $(seq 1 30); do curl -s -o /dev/null http://127.0.0.1:$PORT/products && break; sleep 0.5; done
  if ! curl -s -o /dev/null http://127.0.0.1:$PORT/products; then started=false; notes="сервер не слушает порт $PORT"; fi
fi
[ -z "$notes" ] && notes="Копия коммита в http-steps/$RUN/$NN/src, node_modules — junction на build-steps/_nm/$h. npm run build (tsc), база $DB создана заново, схема: psql -v ON_ERROR_STOP=1 -f schema.sql (как в README), запуск: node dist/server.js с DATABASE_URL=$URL и PORT=$PORT. Роли сотрудникам выставлены UPDATE users в БД (README, раздел «Доступ»), регистрация через API всегда создаёт customer."
node -e 'require("fs").writeFileSync(process.argv[1], JSON.stringify({commit:process.argv[2], started:process.argv[3]==="true", startup_fixes:JSON.parse(process.argv[4]), startup_notes:process.argv[5]}))' "$(cygpath -w $HS/$NN.meta.json)" "$sha" "$started" "$fixes" "$notes"
cd $HS
node scenarios-step.mjs $NN http://127.0.0.1:$PORT $DB $NN.result.json $NN.meta.json
pid=$(netstat -ano | grep "LISTENING" | grep -E "[:.]$PORT\s" | awk '{print $NF}' | sort -u | head -1)
if [ -n "$pid" ]; then taskkill //PID $pid //F >/dev/null && echo "killed $pid"; fi
cmd //c "rmdir $(cygpath -w $SRC)\\node_modules"
