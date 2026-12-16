#!/usr/bin/env bash
# Usage: run-step.sh NN   — build, start, run scenarios, stop for one step of opus-high-simple
set -u
NN=$1
ROOT=/d/Projects/sber-arch-conf-2026/experiment
RUN=opus-high-simple
HS=$ROOT/http-steps/$RUN
SRC=$HS/$NN/src
PORT=$((5440 + 10#$NN))
DB=hs_opus_high_simple_$NN
PG="/c/Program Files/PostgreSQL/18/bin"
SHA=$(git -C $ROOT/runs/$RUN log --format=%H --grep "^step $NN$" -1)

cd "$SRC" || exit 1
h=$(cat package.json package-lock.json 2>/dev/null | sha1sum | cut -c1-12)
NM=$ROOT/build-steps/_nm/$h/node_modules
if [ ! -e node_modules ]; then
  cmd //c "mklink /J $(cygpath -w "$SRC")\\node_modules $(cygpath -w "$NM")" >/dev/null || { echo "junction failed"; exit 1; }
fi
npm run build > "$HS/$NN.build.log" 2>&1; BUILD=$?
echo "build exit $BUILD"

"$PG/dropdb" -h 127.0.0.1 -p 54329 -U postgres --if-exists $DB
"$PG/createdb" -h 127.0.0.1 -p 54329 -U postgres $DB
"$PG/psql" -h 127.0.0.1 -p 54329 -U postgres -d $DB -v ON_ERROR_STOP=1 -q -f schema.sql > "$HS/$NN.schema.log" 2>&1; echo "schema exit $?"

DATABASE_URL=postgres://postgres@127.0.0.1:54329/$DB PORT=$PORT node dist/index.js > "$HS/$NN.server.log" 2>&1 &
for i in $(seq 1 30); do curl -s -o /dev/null http://127.0.0.1:$PORT/products && break; sleep 0.5; done

cd "$HS"
node scenarios-step.mjs $NN http://127.0.0.1:$PORT $DB "$(cygpath -w "$HS/$NN.result.json")" ${SHA:0:7}

PID=$(netstat -ano | grep -E "[:.]$PORT\s" | grep LISTENING | awk '{print $NF}' | sort -u | head -1)
if [ -n "$PID" ]; then taskkill //PID $PID //F >/dev/null && echo "stopped pid $PID"; else echo "no listener on $PORT"; fi
cmd //c "rmdir $(cygpath -w "$SRC")\\node_modules" && echo "junction removed"
