#!/usr/bin/env bash
# Usage: run-step.sh NN   — build, migrate, start, run scenarios, stop (run sonnet-high-hex, portbase 5600)
set -u
NN=$1
ROOT=/d/Projects/sber-arch-conf-2026/experiment
RUN=sonnet-high-hex
HS=$ROOT/http-steps/$RUN
SRC=$HS/$NN/src
PORT=$((5600 + 10#$NN))
DB=hs_sonnet_high_hex_$NN
PG="/c/Program Files/PostgreSQL/18/bin"
SHA=$(git -C $ROOT/runs/$RUN log --format=%h --abbrev=7 --grep "^step $NN$" -1)

cd "$SRC" || exit 1
if [ ! -e node_modules ]; then
  h=$(cat package.json package-lock.json 2>/dev/null | sha1sum | cut -c1-12)
  cmd //c "mklink /J $(cygpath -w "$SRC")\\node_modules $(cygpath -w "$ROOT/build-steps/_nm/$h/node_modules")" > /dev/null || exit 1
fi

npm run build > "$HS/$NN.build.log" 2>&1 || { echo "BUILD FAILED"; tail -20 "$HS/$NN.build.log"; exit 1; }

"$PG/dropdb" -h 127.0.0.1 -p 54329 -U postgres --if-exists $DB
"$PG/createdb" -h 127.0.0.1 -p 54329 -U postgres $DB || exit 1

export PORT DATABASE_URL="postgres://postgres@127.0.0.1:54329/$DB" AUTH_SECRET="hs-secret-0123456789abcdef" \
  ADMIN_EMAIL=admina@test.local ADMIN_PASSWORD=adminA-pass-123
[ "$((10#$NN))" -ge 9 ] && export ADMIN_REGION=region-a

npm run migrate > "$HS/$NN.schema.log" 2>&1 || { echo "MIGRATE FAILED"; tail -20 "$HS/$NN.schema.log"; exit 1; }

node dist/main.js > "$HS/$NN.server.log" 2>&1 &
ok=0
for i in $(seq 1 40); do
  if curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT/health" 2>/dev/null | grep -q 200; then ok=1; break; fi
  sleep 0.5
done
if [ $ok = 1 ]; then
  node "$HS/scenarios-step.mjs" "$NN" "http://127.0.0.1:$PORT" "$DB" "$HS/$NN.result.json" "$SHA" > "$HS/$NN.scenarios.log" 2>&1
  tail -1 "$HS/$NN.scenarios.log"
  grep -E "^S[0-9]+ (FAIL|BLOCKED)" "$HS/$NN.scenarios.log"
else
  echo "SERVER DID NOT START"; tail -20 "$HS/$NN.server.log"
fi

pid=$(netstat -ano | grep -E "[:.]$PORT\s" | grep LISTENING | awk '{print $NF}' | sort -u | head -1)
if [ -n "$pid" ]; then taskkill //PID $pid //F > /dev/null && echo "stopped pid $pid (port $PORT)"; fi
