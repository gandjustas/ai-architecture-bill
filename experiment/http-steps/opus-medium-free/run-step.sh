#!/usr/bin/env bash
# Usage: run-step.sh NN   (builds, starts, runs scenarios, stops)
set -u
NN=$1
ROOT=/d/Projects/sber-arch-conf-2026/experiment
RUN=opus-medium-free
HERE=$ROOT/http-steps/$RUN
SRC=$HERE/$NN/src
PORT=$((5520 + 10#$NN))
DB=hs_opus_medium_free_$NN
PG="/c/Program Files/PostgreSQL/18/bin"
SHA=$(git -C $ROOT/runs/$RUN log --format=%H --grep "^step $NN$" -1)
cd $SRC
h=$(cat package.json package-lock.json 2>/dev/null | sha1sum | cut -c1-12)
if [ ! -e node_modules ]; then
  cmd //c "mklink /J $(cygpath -w $SRC)\\node_modules $(cygpath -w $ROOT/build-steps/_nm/$h/node_modules)" >/dev/null
fi
npm run build > $HERE/$NN.build.log 2>&1 || { echo "BUILD FAILED"; tail -20 $HERE/$NN.build.log; exit 1; }
"$PG/dropdb" -h 127.0.0.1 -p 54329 -U postgres --if-exists $DB
"$PG/createdb" -h 127.0.0.1 -p 54329 -U postgres $DB || exit 1
export PORT DATABASE_URL=postgres://postgres@127.0.0.1:54329/$DB JWT_SECRET=http-steps-test-secret-0123456789 \
  PUBLIC_BASE_URL=http://127.0.0.1:$PORT ADMIN_EMAIL=admina@test.local ADMIN_PASSWORD=AdminPass123 ADMIN_REGION=MOW
node dist/server.js > $HERE/$NN.server.log 2>&1 &
ok=0
for i in $(seq 1 40); do
  if curl -s -o /dev/null http://127.0.0.1:$PORT/api/products; then ok=1; break; fi
  sleep 0.5
done
if [ $ok = 0 ]; then echo "SERVER DID NOT START"; tail -20 $HERE/$NN.server.log; fi
if [ $ok = 1 ]; then
  STARTUP_NOTES="Env vars passed via process environment (no .env): PORT=$PORT, DATABASE_URL (db $DB), JWT_SECRET, PUBLIC_BASE_URL, ADMIN_EMAIL/ADMIN_PASSWORD, ADMIN_REGION=MOW (used from step 09). npm run build, then node dist/server.js; migrations applied by the service at start, admin bootstrapped from env. No direct SQL used." \
  node $HERE/scenarios-step.mjs $NN http://127.0.0.1:$PORT $DB $HERE/$NN.result.json ${SHA:0:7}
fi
pid=$(netstat -ano | grep "LISTENING" | grep ":$PORT " | awk '{print $NF}' | head -1)
[ -n "$pid" ] && taskkill //PID $pid //F >/dev/null
cmd //c rmdir "$(cygpath -w $SRC)\\node_modules"
