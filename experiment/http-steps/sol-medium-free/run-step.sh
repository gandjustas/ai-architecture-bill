#!/bin/bash
# run-step.sh NN  — распаковка уже сделана; junction, сборка, база, запуск, сценарии, остановка.
set -u
n=$1; R=sol-medium-free
ROOT=/d/Projects/sber-arch-conf-2026/experiment
S=$ROOT/http-steps/$R; d=$S/$n/src
PG="/c/Program Files/PostgreSQL/18/bin"
port=$((5400 + 10#$n)); db=hs_sol_medium_free_$n
sha=$(git -C $ROOT/runs/$R log --format=%h --grep "^step $n\$" -1 | cut -c1-7)
h=$(cd $d && cat package.json package-lock.json 2>/dev/null | sha1sum | cut -c1-12)
[ -e $d/node_modules ] || cmd //c "mklink /J $(cygpath -w $d)\\node_modules $(cygpath -w $ROOT/build-steps/_nm/$h/node_modules)" >/dev/null
(cd $d && npm run build > $S/$n.build.log 2>&1) || { echo "BUILD FAILED $n"; tail -20 $S/$n.build.log; exit 1; }
"$PG/dropdb" -h 127.0.0.1 -p 54329 -U postgres --if-exists $db
"$PG/createdb" -h 127.0.0.1 -p 54329 -U postgres $db
"$PG/psql" --dbname=postgres://postgres@127.0.0.1:54329/$db --set=ON_ERROR_STOP=1 -q --file=$d/schema.sql > $S/$n.schema.log 2>&1 || { echo "SCHEMA FAILED $n"; cat $S/$n.schema.log; exit 1; }
(cd $d && PORT=$port DATABASE_URL=postgres://postgres@127.0.0.1:54329/$db node dist/index.js > $S/$n.server.log 2>&1 &)
for i in $(seq 1 30); do curl -s -o /dev/null http://127.0.0.1:$port/products && break; sleep 0.5; done
(cd $S && STEP=$n COMMIT=$sha OUT=$S/$n.result.json STARTUP_NOTES="Сверх README ничего не понадобилось. Копия коммита step $n ($sha) в http-steps/$R/$n/src, node_modules подключены junction из build-steps/_nm/$h, npm run build без ошибок. Пустая база $db, схема: psql --set=ON_ERROR_STOP=1 --file=schema.sql (миграции для новой базы не нужны). Запуск: node dist/index.js с DATABASE_URL и PORT=$port. Роли сотрудников назначены через psql (UPDATE users SET role=..., с шага 09 ещё и region), как велит README; HTTP-операции назначения ролей нет. Отличия API шага от итогового учтены в scenarios-step.mjs (флаги KOP/HAS_*)." node scenarios-step.mjs) | grep -v "^S[0-9]* pass "
pid=$(netstat -ano | grep "LISTENING" | grep ":$port " | awk '{print $5}' | head -1)
[ -n "$pid" ] && taskkill //PID $pid //F >/dev/null
cmd //c "rmdir $(cygpath -w $d)\\node_modules"
echo "done $n pid=$pid log:"; cat $S/$n.server.log | head -20
