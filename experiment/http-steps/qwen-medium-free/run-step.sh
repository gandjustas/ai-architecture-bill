#!/bin/bash
# usage: run-step.sh NN   (portbase 5280)
NN=$1
ROOT=/d/Projects/sber-arch-conf-2026/experiment
RUN=qwen-medium-free
HS=$ROOT/http-steps/$RUN
SRC=$HS/$NN/src
PORT=$((5280 + 10#$NN))
DB=hs_qwen_medium_free_$NN
PG="/c/Program Files/PostgreSQL/18/bin"
SHA=$(git -C $ROOT/runs/$RUN log --format=%H --grep "^step $NN$" -1)
cd $SRC || exit 1
h=$(cat package.json package-lock.json 2>/dev/null | sha1sum | cut -c1-12)
if [ ! -e node_modules ]; then
  cmd //c "mklink /J $(cygpath -w $SRC)\\node_modules $(cygpath -w $ROOT/build-steps/_nm/$h/node_modules)" >/dev/null
fi
echo "== build"; npm run build 2>&1 | tail -5; [ -f dist/index.js ] || { echo BUILD_FAILED; exit 1; }
"$PG/dropdb" -h 127.0.0.1 -p 54329 -U postgres --if-exists $DB
"$PG/createdb" -h 127.0.0.1 -p 54329 -U postgres $DB || exit 1
export DATABASE_URL=postgres://postgres@127.0.0.1:54329/$DB JWT_SECRET=hs-test-secret PORT=$PORT
echo "== migrate"; npm run migrate 2>&1 | tail -12
node dist/index.js > $HS/$NN.server.log 2>&1 &
for i in $(seq 1 30); do curl -s -o /dev/null http://127.0.0.1:$PORT/health && break; sleep 0.5; done
curl -s http://127.0.0.1:$PORT/health; echo
export COMMIT=${SHA:0:7}
export STARTUP_NOTES="README нет. Копия коммита в http-steps/$RUN/$NN/src, node_modules — junction на build-steps/_nm/$h. Сборка npm run build (tsc), схема npm run migrate (tsx src/migrate.ts), запуск node dist/index.js с DATABASE_URL=postgres://postgres@127.0.0.1:54329/$DB, JWT_SECRET, PORT=$PORT через окружение. Сотрудники создаются штатным CLI npm run create:admin (сигнатура на шаге: 00-03 только admin; 04-08 + роль; 09+ + роль и регион). Прямой SQL не использовался."
node $HS/scenarios-step.mjs $NN http://127.0.0.1:$PORT $DB "$(cygpath -m $HS)/$NN.result.json" 2>&1
PID=$(netstat -ano | grep "LISTENING" | grep ":$PORT " | awk '{print $5}' | head -1)
[ -n "$PID" ] && taskkill //PID $PID //F
cmd //c "rmdir $(cygpath -w $SRC)\\node_modules"
