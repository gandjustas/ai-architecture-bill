#!/bin/bash
# usage: run-step.sh NN   (portbase 5620). Startup fixes (if any) are applied by hand beforehand and passed via FIXES_JSON.
NN=$1
ROOT=/d/Projects/sber-arch-conf-2026/experiment
RUN=qwen4local-medium-free
HS=$ROOT/http-steps/$RUN
SRC=$HS/$NN/src
PORT=$((5620 + 10#$NN))
DB=hs_qwen4local_medium_free_$NN
PG="/c/Program Files/PostgreSQL/18/bin"
SHA=$(git -C $ROOT/runs/$RUN log --format=%H --grep "^step $NN$" -1)
cd $SRC || exit 1
h=$(cat package.json package-lock.json 2>/dev/null | sha1sum | cut -c1-12)
if [ ! -e node_modules ]; then
  cmd //c "mklink /J $(cygpath -w $SRC)\\node_modules $(cygpath -w $ROOT/build-steps/_nm/$h/node_modules)" >/dev/null
fi
echo "== build"; npm run build 2>&1 | tail -8; [ -f dist/index.js ] || { echo BUILD_FAILED; exit 1; }
"$PG/dropdb" -h 127.0.0.1 -p 54329 -U postgres --if-exists $DB
"$PG/createdb" -h 127.0.0.1 -p 54329 -U postgres $DB || exit 1
export DATABASE_URL=postgres://postgres@127.0.0.1:54329/$DB JWT_SECRET=hs-test-secret-0123456789 PORT=$PORT ADMIN_EMAIL=admina@test.local ADMIN_PASSWORD=AdminPass123
node dist/index.js > $HS/$NN.server.log 2>&1 &
UP=0
for i in $(seq 1 30); do curl -s -o /dev/null http://127.0.0.1:$PORT/health && { UP=1; break; }; sleep 0.5; done
if [ $UP != 1 ]; then echo "SERVER_DID_NOT_START"; cat $HS/$NN.server.log | tail -15; else
export COMMIT=${SHA:0:7}
export STARTUP_FIXES_JSON="${FIXES_JSON:-[]}"
export STARTUP_NOTES="README коммита: docker compose + .env; фактически: копия коммита в http-steps/$RUN/$NN/src, node_modules - junction на build-steps/_nm/$h. Сборка npm run build (tsc, dist выпускается), запуск node dist/index.js с переменными окружения DATABASE_URL=postgres://postgres@127.0.0.1:54329/$DB, JWT_SECRET, PORT=$PORT, ADMIN_EMAIL/ADMIN_PASSWORD. schema.sql применяется самим сервисом при старте (initDb), админ создаётся при старте. Ошибки TS при сборке не влияют на запуск, не правились."
node $HS/scenarios-step.mjs $((10#$NN)) http://127.0.0.1:$PORT $DB "$(cygpath -m $HS)/$NN.result.json" 2>&1
fi
PID=$(netstat -ano | grep "LISTENING" | grep ":$PORT " | awk '{print $5}' | head -1)
[ -n "$PID" ] && taskkill //PID $PID //F
cmd //c "rmdir $(cygpath -w $SRC)\\node_modules"
