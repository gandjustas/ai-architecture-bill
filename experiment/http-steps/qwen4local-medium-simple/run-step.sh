#!/usr/bin/env bash
# Usage: run-step.sh NN  — fix startup typo, build, prepare DB, start, run scenarios, stop (qwen4local-medium-simple)
NN=$1
ROOT=/d/Projects/sber-arch-conf-2026/experiment
RUN=qwen4local-medium-simple
HS=$ROOT/http-steps/$RUN
SRC=$HS/$NN/src
PORT=$((5600 + 10#$NN))
DB=hs_qwen4local_medium_simple_$NN
PG="/c/Program Files/PostgreSQL/18/bin"
URL=postgres://postgres@127.0.0.1:54329/$DB
SHA=$(git -C $ROOT/runs/$RUN log --format=%h --grep "^step $NN$" -1 | cut -c1-7)
cd $SRC || exit 1
# startup fix: src/index.ts:11 has U+2026 instead of "s.env.JWT_" (tsc TS1127)
if grep -q 'proces…CRET' src/index.ts; then
  sed -i 's/proces…CRET/process.env.JWT_SECRET/' src/index.ts
fi
grep -n 'JWT_SECRET =' src/index.ts
h=$(cat package.json package-lock.json 2>/dev/null | sha1sum | cut -c1-12)
if [ ! -e node_modules ]; then
  cmd //c "mklink /J $(cygpath -w $SRC)\\node_modules $(cygpath -w $ROOT/build-steps/_nm/$h/node_modules)" >/dev/null || exit 1
fi
npm run build > $HS/$NN.build.log 2>&1; BRC=$?; echo "build rc=$BRC"
BNOTE=""
if [ $BRC -ne 0 ]; then BNOTE=" ВНИМАНИЕ: npm run build (tsc) завершается с кодом $BRC из-за ошибок типов в коде сервиса ($(grep -c 'error TS' $HS/$NN.build.log) шт., см. $NN.build.log: $(grep 'error TS' $HS/$NN.build.log | sed 's/^src\/index.ts//' | cut -c1-110 | tr '\n' ';')), но tsc всё равно эмитит dist/index.js, сервис стартует и работает; код не правился."; fi
"$PG/dropdb" -h 127.0.0.1 -p 54329 -U postgres --if-exists $DB
"$PG/createdb" -h 127.0.0.1 -p 54329 -U postgres $DB || exit 1
"$PG/psql" $URL -q -v ON_ERROR_STOP=1 -f schema.sql; echo "schema rc=$?"
DATABASE_URL=$URL JWT_SECRET=http-steps-secret-0123456789 PORT=$PORT node dist/index.js > $HS/$NN.server.log 2>&1 &
for i in $(seq 1 30); do curl -s -o /dev/null http://127.0.0.1:$PORT/api/products && break; sleep 0.5; done
cd $HS
FIX='["src/index.ts:11 - `const JWT_SECRET = proces…CRET || ...`: в идентификаторе вместо `s.env.JWT_` стоял символ многоточия (U+2026), tsc TS1127/TS1005 (2 ошибки сборки). Заменено `proces…CRET` на `process.env.JWT_SECRET` (имя по README). После правки ошибки TS1127/TS1005 исчезают (прочие ошибки типов на шагах 04-08, если есть, см. startup_notes)."]'
COMMIT=$SHA STARTUP_FIXES="$FIX" STARTUP_NOTES="$(cat $HS/startup_notes.txt | sed "s/@DB@/$DB/; s/@PORT@/$PORT/")$BNOTE" \
  node scenarios-step.mjs $NN http://127.0.0.1:$PORT/api $DB $HS/$NN.result.json
PID=$(netstat -ano | grep "LISTENING" | grep ":$PORT " | awk '{print $5}' | head -1)
[ -n "$PID" ] && taskkill //PID $PID //F
cmd //c rmdir "$(cygpath -w $SRC)\\node_modules"
