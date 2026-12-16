#!/bin/bash
# Driver: build + run each step. Usage: run-steps.sh [NN ...]
ROOT=/d/Projects/sber-arch-conf-2026/experiment
R=opus-medium-simple; PB=5500
HS=$ROOT/http-steps/$R
PG="/c/Program Files/PostgreSQL/18/bin"
steps=${@:-00 01 02 03 04 05 06 07 08 09 10}
for n in $steps; do
  echo "=== step $n"
  d=$HS/$n/src; port=$((PB + 10#$n)); db=hs_opus_medium_simple_$n
  sha=$(git -C $ROOT/runs/$R log --format=%h --abbrev=7 --grep "^step $n$" -1)
  h=$(cd $d; cat package.json package-lock.json 2>/dev/null | sha1sum | cut -c1-12)
  [ -e $d/node_modules ] || cmd //c "mklink /J $(cygpath -w $d)\\node_modules $(cygpath -w $ROOT/build-steps/_nm/$h/node_modules)" >/dev/null
  (cd $d && npm run build > $HS/$n.build.log 2>&1) || { echo "BUILD FAILED $n"; tail -20 $HS/$n.build.log; continue; }
  "$PG/dropdb" -h 127.0.0.1 -p 54329 -U postgres --if-exists $db
  "$PG/createdb" -h 127.0.0.1 -p 54329 -U postgres $db
  "$PG/psql" -q -v ON_ERROR_STOP=1 "postgres://postgres@127.0.0.1:54329/$db" -f $d/schema.sql > $HS/$n.schema.log 2>&1 || { echo "SCHEMA FAILED $n"; cat $HS/$n.schema.log; continue; }
  (cd $d && DATABASE_URL=postgres://postgres@127.0.0.1:54329/$db PORT=$port node dist/index.js > $HS/$n.server.log 2>&1 &)
  for i in $(seq 1 30); do curl -s -o /dev/null http://127.0.0.1:$port/products && break; sleep 0.5; done
  META="{\"startup_fixes\":[],\"startup_notes\":\"git archive of commit $sha; node_modules junction to build-steps/_nm/$h; npm run build (tsc); schema applied with psql -f schema.sql into fresh DB $db (as in README); server started with node dist/index.js, env DATABASE_URL and PORT=$port. Staff roles (and regions from step 09) set via SQL UPDATE users as README prescribes.\"}" \
    node $HS/scenarios-step.mjs $n http://127.0.0.1:$port $db "$(cygpath -w $HS/$n.result.json)" "$(cygpath -w $HS/$n.server.log)" $sha > $HS/$n.run.log 2>&1
  tail -1 $HS/$n.run.log
  pid=$(netstat -ano | grep "LISTENING" | grep ":$port " | awk '{print $5}' | head -1)
  [ -n "$pid" ] && taskkill //PID $pid //F >/dev/null
  cmd //c rmdir "$(cygpath -w $d)\\node_modules"
done
