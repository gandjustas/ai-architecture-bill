#!/usr/bin/env bash
# Usage: run-step.sh NN   (build, fresh DB, start server, run scenarios, stop server)
set -u
NN=$1
ROOT=/d/Projects/sber-arch-conf-2026/experiment
RUN=glm-default-free
HERE=$ROOT/http-steps/$RUN
SRC=$HERE/$NN/src
PORT=$((5220 + 10#$NN))
DBN=hs_glm_default_free_$NN
PGBIN="/c/Program Files/PostgreSQL/18/bin"
SHA=$(git -C $ROOT/runs/$RUN log --format=%h --abbrev=7 --grep "^step $NN$" -1)

cd "$SRC" || exit 1
npm run build > ../build.log 2>&1
echo "build: $(grep -c 'error TS' ../build.log) TS errors"

"$PGBIN/dropdb" -h 127.0.0.1 -p 54329 -U postgres --if-exists $DBN
"$PGBIN/createdb" -h 127.0.0.1 -p 54329 -U postgres $DBN || exit 1

export PORT PGHOST=127.0.0.1 PGPORT=54329 PGDATABASE=$DBN PGUSER=postgres PGPASSWORD= INIT_DB=true JWT_SECRET=test-secret-steps
node dist/server.js > "$HERE/$NN.server.log" 2>&1 &
for i in $(seq 1 30); do
  curl -s -o /dev/null "http://127.0.0.1:$PORT/health" && break
  sleep 0.5
done
if ! curl -s -o /dev/null "http://127.0.0.1:$PORT/health"; then
  echo "SERVER NOT STARTED"; tail -20 "$HERE/$NN.server.log"; exit 2
fi

node "$HERE/scenarios-step.mjs" $NN "http://127.0.0.1:$PORT" $DBN "$(cygpath -m "$HERE/$NN.result.json")" "$(cygpath -m "$SRC")" "$(cygpath -m "$HERE/$NN.server.log")" $SHA
RC=$?

PID=$(netstat -ano | grep -E "[:.]$PORT\s" | grep LISTENING | awk '{print $NF}' | sort -u | head -1)
if [ -n "$PID" ]; then taskkill //PID $PID //F > /dev/null && echo "stopped pid $PID"; fi
exit $RC
