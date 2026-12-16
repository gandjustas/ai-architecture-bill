#!/bin/bash
# usage: run-step.sh NN   (run from anywhere)
NN=$1
ROOT=/d/Projects/sber-arch-conf-2026/experiment
R=sonnet-medium-free
HS=$ROOT/http-steps/$R
SRC=$HS/$NN/src
PORT=$((5640 + 10#$NN))
DB=hs_sonnet_medium_free_$NN
PG="/c/Program Files/PostgreSQL/18/bin"
read SHA H < $HS/$NN/meta.txt
WSRC=$(cygpath -w $SRC); WNM=$(cygpath -w $ROOT/build-steps/_nm/$H/node_modules)
[ -e $SRC/node_modules ] || cmd //c "mklink /J $WSRC\\node_modules $WNM" >/dev/null
cd $SRC
npm run build > $HS/$NN.build.log 2>&1; echo "build rc=$?"
"$PG/dropdb" -h 127.0.0.1 -p 54329 -U postgres --if-exists $DB
"$PG/createdb" -h 127.0.0.1 -p 54329 -U postgres $DB
cat > .env <<ENV
PORT=$PORT
DATABASE_URL=postgres://postgres@127.0.0.1:54329/$DB
JWT_SECRET=hs-step-secret
ADMIN_EMAIL=admina@test.local
ADMIN_PASSWORD=adminA-pass-123
ADMIN_REGION=region-a
ENV
node --env-file=.env dist/index.js > $HS/$NN.server.log 2>&1 &
ok=0
for i in $(seq 1 40); do curl -s -o /dev/null http://127.0.0.1:$PORT/health && { ok=1; break; }; sleep 0.5; done
echo "health ok=$ok"
if [ $ok = 1 ]; then
  STEP=$NN BASE_URL=http://127.0.0.1:$PORT DB_NAME=$DB OUT="$(cygpath -m $HS/$NN.result.json)" COMMIT=$SHA \
  STARTUP_NOTES="git archive $SHA -> $NN/src, junction node_modules, npm run build, .env (PORT=$PORT, DATABASE_URL=.../$DB, JWT_SECRET, ADMIN_EMAIL/ADMIN_PASSWORD, ADMIN_REGION=region-a), node --env-file=.env dist/index.js; schema.sql applied automatically on start." \
  node $HS/scenarios-step.mjs > $HS/$NN.scenarios.log 2>&1
  tail -1 $HS/$NN.scenarios.log
fi
PID=$(netstat -ano | grep "LISTENING" | grep ":$PORT " | awk '{print $5}' | sort -u | head -1)
[ -n "$PID" ] && taskkill //PID $PID //F
cmd //c "rmdir $WSRC\\node_modules"
