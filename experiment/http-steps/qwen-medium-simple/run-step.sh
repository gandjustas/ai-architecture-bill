#!/usr/bin/env bash
# Usage: run-step.sh NN  — build, prepare DB, start, run scenarios, stop (qwen-medium-simple)
NN=$1
ROOT=/d/Projects/sber-arch-conf-2026/experiment
RUN=qwen-medium-simple
HS=$ROOT/http-steps/$RUN
SRC=$HS/$NN/src
PORT=$((5260 + 10#$NN))
DB=hs_qwen_medium_simple_$NN
PG="/c/Program Files/PostgreSQL/18/bin"
URL=postgres://postgres@127.0.0.1:54329/$DB
SHA=$(git -C $ROOT/runs/$RUN log --format=%h --grep "^step $NN$" -1 | cut -c1-7)
cd $SRC || exit 1
h=$(cat package.json package-lock.json 2>/dev/null | sha1sum | cut -c1-12)
if [ ! -e node_modules ]; then
  cmd //c "mklink /J $(cygpath -w $SRC)\\node_modules $(cygpath -w $ROOT/build-steps/_nm/$h/node_modules)" >/dev/null || exit 1
fi
npm run build > $HS/$NN.build.log 2>&1; echo "build rc=$?"
"$PG/dropdb" -h 127.0.0.1 -p 54329 -U postgres --if-exists $DB
"$PG/createdb" -h 127.0.0.1 -p 54329 -U postgres $DB || exit 1
"$PG/psql" $URL -q -v ON_ERROR_STOP=1 -f schema.sql; echo "schema rc=$?"
DATABASE_URL=$URL ADMIN_EMAIL=admina@test.local ADMIN_PASSWORD=admin123 ADMIN_REGION=msk node dist/seed.js; echo "seed rc=$?"
DATABASE_URL=$URL PORT=$PORT node dist/index.js > $HS/$NN.server.log 2>&1 &
for i in $(seq 1 30); do curl -s -o /dev/null http://127.0.0.1:$PORT/products && break; sleep 0.5; done
cd $HS
COMMIT=$SHA STARTUP_FIXES='[]' STARTUP_NOTES="$(cat $HS/startup_notes.txt | sed "s/@DB@/$DB/; s/@PORT@/$PORT/")" \
  node scenarios-step.mjs $NN http://127.0.0.1:$PORT $DB $HS/$NN.result.json
PID=$(netstat -ano | grep "LISTENING" | grep ":$PORT " | awk '{print $5}' | head -1)
[ -n "$PID" ] && taskkill //PID $PID //F
cmd //c rmdir "$(cygpath -w $SRC)\\node_modules"
