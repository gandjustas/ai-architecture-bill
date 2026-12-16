#!/usr/bin/env bash
# Usage: run-step.sh NN   — builds, starts, runs scenarios, stops the server of step NN.
set -u
NN=$1
ROOT=/d/Projects/sber-arch-conf-2026/experiment
RUN=astra-medium-free
PORT=$((5340 + 10#$NN))
DB=hs_astra_medium_free_$NN
PGBIN="/c/Program Files/PostgreSQL/18/bin"
HS=$ROOT/http-steps/$RUN
SRC=$HS/$NN/src
SHA=$(git -C $ROOT/runs/$RUN log --format=%H --grep "^step $NN$" -1)
export DATABASE_URL=postgresql://postgres@127.0.0.1:54329/$DB

cd "$SRC" || exit 1
H=$(cat package.json package-lock.json 2>/dev/null | sha1sum | cut -c1-12)
NM=$ROOT/build-steps/_nm/$H
echo "step $NN sha ${SHA:0:7} nm $H done=$(cat $NM/.done)"
if [ ! -e node_modules ]; then
  cmd //c "mklink /J $(cygpath -w "$SRC")\\node_modules $(cygpath -w "$NM")\\node_modules" || exit 1
fi
rm -rf dist
npm run build > "$HS/$NN.build.log" 2>&1; echo "build exit $?"
[ -f dist/server.js ] || { echo "NO dist/server.js"; tail -20 "$HS/$NN.build.log"; exit 2; }

"$PGBIN/dropdb" -h 127.0.0.1 -p 54329 -U postgres --if-exists $DB
"$PGBIN/createdb" -h 127.0.0.1 -p 54329 -U postgres $DB || exit 3
"$PGBIN/psql" --dbname=$DATABASE_URL -v ON_ERROR_STOP=1 -q -f schema.sql > "$HS/$NN.schema.log" 2>&1; echo "schema exit $?"

if netstat -ano | grep -q ":$PORT .*LISTENING"; then echo "port $PORT busy"; exit 4; fi
PORT=$PORT node dist/server.js > "$HS/$NN.server.log" 2>&1 &
for i in $(seq 1 30); do
  curl -s -o /dev/null "http://127.0.0.1:$PORT/api/products" && break
  sleep 0.5
done
curl -s -o /dev/null -w "products http %{http_code}\n" "http://127.0.0.1:$PORT/api/products"

STEP=$NN BASE_URL=http://127.0.0.1:$PORT/api OUT="$(cygpath -m "$HS")/$NN.result.json" COMMIT=${SHA:0:7} \
  node "$HS/scenarios-step.mjs" > "$HS/$NN.scenarios.log" 2>&1
echo "scenarios exit $?"; cat "$HS/$NN.scenarios.log"

PID=$(netstat -ano | grep ":$PORT .*LISTENING" | awk '{print $5}' | sort -u | head -1)
[ -n "$PID" ] && taskkill //PID $PID //F
cmd //c rmdir "$(cygpath -w "$SRC")\\node_modules"
echo "--- server log"; tail -30 "$HS/$NN.server.log"
